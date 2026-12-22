; H1-2597683: keep the installation directory out of reach of accounts that are
; not administrators.
;
; The installer runs elevated and lets whoever installs choose the destination,
; interactively or with /D=. Outside Program Files that destination usually
; inherits permissions that let any user change it (the root of a drive passes
; Authenticated Users: Modify down to every new folder). Everything we put there
; is later run with administrator rights: by the next installer, which runs the
; old uninstaller elevated; by an administrator starting the app; and by the
; virtual camera, which registers a DLL from it machine-wide.
;
; Fixing the permissions after the files are extracted is not enough. Handles
; opened before an ACL change survive it, files can be swapped while extraction
; and the VC++ download run, and whoever can rename a parent folder can put a
; tree of their own at the same path. So, before anything is extracted:
;
;   SLD_CheckInstallDir    read-only. Decides what to do with $INSTDIR - kept only
;                          if it and everything in it are admin-only, with no
;                          links - and checks every existing parent; asks before
;                          installing under a parent that other accounts can
;                          rename or re-permission.
;   SLD_GateOldUninstaller (installer.nsh) stops electron-builder from running a
;                          previous version's uninstaller that we cannot trust,
;                          including one whose tree it would walk is not
;                          admin-only throughout.
;   SLD_PrepareInstallDir  moves an untrusted $INSTDIR aside, removes empty
;                          untrusted parents, creates what is missing with a
;                          protected descriptor (refusing any of it that someone
;                          else created after the check), holds $INSTDIR open so
;                          the old uninstaller cannot delete it and let the
;                          template's SetOutPath recreate it with inherited
;                          permissions, and checks the parents again.
;
; customInstall checks $INSTDIR again once the template's steps are done.
;
; Installer pass only: none of this is used by the uninstaller.

!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER

; Owner Administrators, inheritance blocked, SYSTEM and Administrators full
; control, Users and both application package groups read/execute: the same as
; Program Files grants, without TrustedInstaller. The package groups let
; AppContainer processes load the virtual camera module from here.
!define SLD_LOCKED_DIR_SDDL "O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;BU)(A;OICI;FRFX;;;AC)(A;OICI;FRFX;;;S-1-15-2-2)"

!define SLD_SID_TRUSTEDINSTALLER "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"

; Rights that let an account change what is in a directory or file, or the
; rules that protect it: write data/add file, append/add subdirectory, write
; EA, delete child, write attributes, DELETE, WRITE_DAC, WRITE_OWNER,
; GENERIC_ALL, GENERIC_WRITE.
!define SLD_CONTENTS_RIGHTS 0x500D0156

; Rights on a parent folder that let an account replace a child: renaming it
; away (DELETE on the folder itself, or delete child), or granting itself either
; (WRITE_DAC, WRITE_OWNER, GENERIC_ALL). Plain "create subfolder" is allowed;
; the root of the system drive grants it to everyone.
!define SLD_ANCESTOR_RIGHTS 0x100D0040

Var SLD_InstDirAction   ; keep | create | unlink | quarantine
Var SLD_RemovableTop    ; highest empty untrusted parent we will remove and recreate
Var SLD_CreateBase      ; deepest judged parent; everything below it is ours to create
Var SLD_AcceptedUnsafe  ; 1 if the user chose to install under an unprotected parent
Var SLD_TrustedTree     ; a folder whose whole tree SLD_TreeProblem passed (walked once)
Var SLD_HkcuStandIn     ; key handle HKEY_CURRENT_USER is redirected to, or ""

; Volatile, admin-only, always empty. Stands in for HKEY_CURRENT_USER while
; electron-builder looks for a per-user installation to uninstall.
!define SLD_HKCU_STANDIN_KEY "SOFTWARE\${APP_GUID}-installer-empty"
Var SLD_InstDirHandle   ; held from SLD_PrepareInstallDir to the end of customInstall

!macro SLD_Fatal MESSAGE
  DetailPrint "${MESSAGE}"
  MessageBox MB_OK|MB_ICONSTOP "${MESSAGE}" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

; Push SID pointer; Call; Pop string ("" on failure).
Function SLD_SidToString
  Exch $0
  Push $1
  Push $2
  StrCpy $1 0
  System::Call 'advapi32::ConvertSidToStringSidW(p r0, *p .r1) i .r2'
  ${If} $2 = 0
    StrCpy $0 ""
  ${Else}
    System::Call 'kernel32::lstrcpynW(w .r0, p r1, i ${NSIS_MAX_STRLEN}) p'
    System::Call 'kernel32::LocalFree(p r1) p'
  ${EndIf}
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Push "X:\a\b"; Call; Pop "X:\a". The parent of a root is "".
; Expects a path from GetFullPathNameW without a trailing backslash.
Function SLD_ParentOf
  Exch $0
  Push $1
  Push $2
  StrLen $1 $0
  ${If} $1 <= 3
    StrCpy $0 ""
  ${Else}
    ${Do}
      IntOp $1 $1 - 1
      StrCpy $2 $0 1 $1
    ${LoopUntil} $2 == "\"
    ${If} $1 = 2
      StrCpy $0 $0 3
    ${Else}
      StrCpy $0 $0 $1
    ${EndIf}
  ${EndIf}
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Push path; Call; Pop the full path without a trailing backslash, or "" if
; it is not on a drive letter (UNC, \\?\, device paths).
Function SLD_NormalizePath
  Exch $0
  Push $1
  Push $2
  System::Call 'kernel32::GetFullPathNameW(w r0, i ${NSIS_MAX_STRLEN}, w .r1, p 0) i .r2'
  ${If} $2 = 0
  ${OrIf} $2 >= ${NSIS_MAX_STRLEN}
    StrCpy $0 ""
  ${Else}
    StrCpy $0 $1
    ${Do}
      StrLen $1 $0
      StrCpy $2 $0 1 -1
      ${If} $1 > 3
      ${AndIf} $2 == "\"
        StrCpy $0 $0 -1
      ${Else}
        ${ExitDo}
      ${EndIf}
    ${Loop}
    StrCpy $2 $0 2 1
    ${If} $2 != ":\"
      StrCpy $0 ""
    ${EndIf}
  ${EndIf}
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; Push mode; Push path; Call; Pop reason ("" if trusted).
;
; mode "contents": nobody but SYSTEM, Administrators and TrustedInstaller may
;   change the object. Inherit-only entries count too, since they decide what
;   new files in it get.
; mode "ancestor": nobody else may rename the object or give themselves the
;   right to. Inherit-only entries are skipped: they are already reflected in
;   the children's own lists, which are checked separately.
;
; Fails closed: anything we cannot read or do not understand is a reason.
Function SLD_DirProblem
  Exch $1
  Exch
  Exch $2
  Push $0
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3

  StrCpy $0 ""
  StrCpy $3 0

  System::Call 'kernel32::GetFileAttributesW(w r1) i .r8'
  ${If} $8 = -1
    StrCpy $0 "$1 could not be examined"
    Goto sld_dp_done
  ${EndIf}
  IntOp $9 $8 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
  ${If} $9 <> 0
    StrCpy $0 "$1 is a junction or symbolic link"
    Goto sld_dp_done
  ${EndIf}

  ${If} $2 == "ancestor"
    StrCpy $R2 ${SLD_ANCESTOR_RIGHTS}
  ${Else}
    StrCpy $R2 ${SLD_CONTENTS_RIGHTS}
  ${EndIf}

  ; SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
  System::Call 'advapi32::GetNamedSecurityInfoW(w r1, i 1, i 5, *p .r4, p 0, *p .r5, p 0, *p .r3) i .r8'
  ${If} $8 <> 0
    StrCpy $3 0
    StrCpy $0 "the permissions of $1 could not be read (error $8)"
    Goto sld_dp_done
  ${EndIf}

  ; An owner can always rewrite the permissions.
  Push $4
  Call SLD_SidToString
  Pop $9
  ${If} $9 != "S-1-5-18"
  ${AndIf} $9 != "S-1-5-32-544"
  ${AndIf} $9 != "${SLD_SID_TRUSTEDINSTALLER}"
    StrCpy $0 "$1 is owned by an account that is not an administrator ($9)"
    Goto sld_dp_done
  ${EndIf}

  ${If} $5 = 0
    StrCpy $0 "$1 has no access control list, so anyone can change it"
    Goto sld_dp_done
  ${EndIf}

  ; ACL header: AclRevision, Sbz1, AclSize (WORD); AceCount (WORD), Sbz2
  System::Call '*$5(i, i .r9)'
  IntOp $6 $9 & 0xFFFF

  StrCpy $7 0
  ${While} $7 < $6
    System::Call 'advapi32::GetAce(p r5, i r7, *p .r10) i .r8'
    ${If} $8 = 0
      StrCpy $0 "the permissions of $1 could not be read"
      ${ExitWhile}
    ${EndIf}
    ; ACE_HEADER: AceType (BYTE), AceFlags (BYTE), AceSize (WORD); then Mask,
    ; then the SID for the plain allow and deny types.
    System::Call '*$R0(i .r11, i .r13)'
    IntOp $8 $R1 >> 8
    IntOp $8 $8 & 0x08 ; INHERIT_ONLY_ACE
    IntOp $R1 $R1 & 0xFF
    IntOp $R3 $R3 & $R2

    ${If} $R1 = 0 ; ACCESS_ALLOWED_ACE_TYPE
      ${If} $8 <> 0
      ${AndIf} $2 == "ancestor"
        StrCpy $R3 0
      ${EndIf}
      ${If} $R3 <> 0
        IntOp $9 $R0 + 8
        Push $9
        Call SLD_SidToString
        Pop $9
        ; CREATOR OWNER and OWNER RIGHTS stand for the owner, already checked.
        ${If} $9 != "S-1-5-18"
        ${AndIf} $9 != "S-1-5-32-544"
        ${AndIf} $9 != "${SLD_SID_TRUSTEDINSTALLER}"
        ${AndIf} $9 != "S-1-3-0"
        ${AndIf} $9 != "S-1-3-4"
          StrCpy $0 "$1 can be changed by an account that is not an administrator ($9)"
          ${ExitWhile}
        ${EndIf}
      ${EndIf}
    ${ElseIf} $R1 <> 1 ; anything but a plain deny, e.g. conditional entries
      StrCpy $0 "$1 has an access rule of a kind the installer cannot evaluate (type $R1)"
      ${ExitWhile}
    ${EndIf}
    IntOp $7 $7 + 1
  ${EndWhile}

sld_dp_done:
  ${If} $3 <> 0
    System::Call 'kernel32::LocalFree(p r3) p'
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Exch $0
  Exch
  Pop $2
  Exch
  Pop $1
FunctionEnd

; Push path; Call; Pop the first reason any existing parent of path fails the
; "ancestor" check, or "". The path itself is not checked.
Function SLD_AncestorsProblem
  Exch $1
  Push $0
  Push $2
  Push $3
  StrCpy $0 ""
  StrCpy $2 $1
  ${Do}
    Push $2
    Call SLD_ParentOf
    Pop $2
    ${If} $2 == ""
      ${ExitDo}
    ${EndIf}
    StrLen $3 $2
    ${If} $3 = 3
      ; network and removable drives: permissions there are not ours to
      ; enforce, or not there at all
      System::Call 'kernel32::GetDriveTypeW(w r2) i .r3'
      ${If} $3 <> 3 ; DRIVE_FIXED
        StrCpy $0 "$2 is not a fixed local drive"
        ${ExitDo}
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w r2) i .r3 ?e'
    Pop $0
    ${If} $3 = -1
      ${If} $0 <> 2
      ${AndIf} $0 <> 3
        StrCpy $0 "$2 could not be examined (error $0)"
        ${ExitDo}
      ${EndIf}
      StrCpy $0 ""
    ${Else}
      Push "ancestor"
      Push $2
      Call SLD_DirProblem
      Pop $0
      ${If} $0 != ""
        ${ExitDo}
      ${EndIf}
    ${EndIf}
  ${Loop}
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
FunctionEnd

; electron-builder's uninstallOldVersion HKEY_CURRENT_USER reads the per-user
; UninstallString and runs it elevated. Validating or deleting that value
; first does not help: any unelevated process running as this user can write
; it again before the template reads it. And a per-user uninstaller always
; lives in a folder that user can change, so we never want it run elevated.
; So while that step runs, HKEY_CURRENT_USER in this process is redirected
; to a new, empty key only administrators can write, and the template finds
; nothing. (HKLM needs none of this: only administrators can write the keys
; it reads there, so its second read returns what SLD_UninstallerProblem
; checked.)
;
; Fails the installation if the stand-in cannot be set up.
Function SLD_HideCurrentUserHive
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ; a stand-in left by an installer that did not finish - volatile keys go
  ; at reboot anyway
  System::Call 'advapi32::RegDeleteKeyExW(p 0x80000002, w "${SLD_HKCU_STANDIN_KEY}", i 0x100, i 0) i'
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "O:BAD:P(A;;KA;;;SY)(A;;KA;;;BA)", i 1, *p .r1, p 0) i .r2'
  ${If} $2 = 0
    !insertmacro SLD_Fatal "The installer could not prepare a safe registry view (security descriptor)."
  ${EndIf}
  System::Call '*(i 12, p r1, i 0) p .r2'
  ; HKLM, REG_OPTION_VOLATILE, KEY_READ | KEY_WOW64_64KEY
  StrCpy $3 0
  System::Call 'advapi32::RegCreateKeyExW(p 0x80000002, w "${SLD_HKCU_STANDIN_KEY}", i 0, p 0, i 1, i 0x20119, p r2, *p .r0, *i .r3) i .r4'
  System::Free $2
  System::Call 'kernel32::LocalFree(p r1) p'
  ; must be a key we just created (REG_CREATED_NEW_KEY), so certainly empty
  ${If} $4 <> 0
  ${OrIf} $3 <> 1
    ${If} $4 = 0
      System::Call 'advapi32::RegCloseKey(p r0) i'
    ${EndIf}
    !insertmacro SLD_Fatal "The installer could not prepare a safe registry view (error $4)."
  ${EndIf}
  System::Call 'advapi32::RegOverridePredefKey(p 0x80000001, p r0) i .r4'
  ${If} $4 <> 0
    System::Call 'advapi32::RegCloseKey(p r0) i'
    !insertmacro SLD_Fatal "The installer could not prepare a safe registry view (error $4)."
  ${EndIf}
  StrCpy $SLD_HkcuStandIn $0
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Undoes SLD_HideCurrentUserHive. Safe to call when nothing is hidden.
Function SLD_RestoreCurrentUserHive
  ${If} $SLD_HkcuStandIn != ""
    System::Call 'advapi32::RegOverridePredefKey(p 0x80000001, p 0) i'
    System::Call 'advapi32::RegCloseKey(p $SLD_HkcuStandIn) i'
    System::Call 'advapi32::RegDeleteKeyExW(p 0x80000002, w "${SLD_HKCU_STANDIN_KEY}", i 0x100, i 0) i'
    StrCpy $SLD_HkcuStandIn ""
  ${EndIf}
FunctionEnd

; Push file; Call; Pop "" or a reason. A file with more than one name may be
; the same file as one outside the tree, which writing to it here would
; change - extraction overwrites in place.
Function SLD_LinkProblem
  Exch $1
  Push $0
  Push $2
  Push $3
  Push $4
  StrCpy $0 ""
  ; FILE_READ_ATTRIBUTES, share everything, OPEN_EXISTING,
  ; FILE_FLAG_OPEN_REPARSE_POINT
  System::Call 'kernel32::CreateFileW(w r1, i 0x80, i 7, p 0, i 3, i 0x00200000, p 0) p .r2'
  ${If} $2 = -1
  ${OrIf} $2 = 0
    StrCpy $0 "$1 could not be opened"
  ${Else}
    ; BY_HANDLE_FILE_INFORMATION, 52 bytes; nNumberOfLinks is the 11th DWORD
    System::Call '*(i,i,i,i,i,i,i,i,i,i,i,i,i) p .r3'
    System::Call 'kernel32::GetFileInformationByHandle(p r2, p r3) i .r4'
    ${If} $4 = 0
      StrCpy $0 "$1 could not be examined"
    ${Else}
      System::Call '*$3(i,i,i,i,i,i,i,i,i,i, i .r4)'
      ${If} $4 > 1
        StrCpy $0 "$1 is linked to another file ($4 names)"
      ${EndIf}
    ${EndIf}
    System::Free $3
    System::Call 'kernel32::CloseHandle(p r2)'
  ${EndIf}
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
FunctionEnd

; Push dir; Call; Pop "" or the first reason something below dir (not dir
; itself) cannot be trusted: every entry must pass the "contents" check
; (which also refuses junctions and symbolic links) and every file must have
; a single name. Never follows a reparse point - finding one is a reason.
;
; A locked-down top folder says nothing about what is below it: entries can
; carry their own permissions, and anything planted while the folder was
; writable stays after it is locked. Elevated extraction writes into the
; tree, and the old uninstaller walks it (electron-builder's atomicRMDir
; descends through junctions) moving files out of wherever it leads.
;
; Recursion keeps one FindFirst handle per level in $3, restored on return.
Function SLD_TreeProblem
  Exch $1
  Push $0
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $0 ""
  ClearErrors
  FindFirst $3 $4 "$1\*"
  ${If} ${Errors}
    StrCpy $0 "$1 could not be listed"
  ${Else}
    ${DoWhile} $4 != ""
      ${If} $4 != "."
      ${AndIf} $4 != ".."
        StrCpy $5 "$1\$4"
        Push "contents"
        Push $5
        Call SLD_DirProblem
        Pop $0
        ${If} $0 != ""
          ${ExitDo}
        ${EndIf}
        System::Call 'kernel32::GetFileAttributesW(w r5) i .r2'
        IntOp $2 $2 & 0x10 ; FILE_ATTRIBUTE_DIRECTORY
        ${If} $2 <> 0
          Push $5
          Call SLD_TreeProblem
        ${Else}
          Push $5
          Call SLD_LinkProblem
        ${EndIf}
        Pop $0
        ${If} $0 != ""
          ${ExitDo}
        ${EndIf}
      ${EndIf}
      FindNext $3 $4
    ${Loop}
    FindClose $3
  ${EndIf}
  ClearErrors
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
FunctionEnd

; Push dir; Push name; Call; Pop 1 if dir contains nothing but name (pass ""
; to ask whether it is empty), else 0. 0 as well if it cannot be listed.
Function SLD_HasOnlyEntry
  Exch $1
  Exch
  Exch $2
  Push $0
  Push $3
  Push $4
  StrCpy $0 1
  ClearErrors
  FindFirst $3 $4 "$2\*"
  ${If} ${Errors}
    StrCpy $0 0
  ${Else}
    ${DoWhile} $4 != ""
      ${If} $4 != "."
      ${AndIf} $4 != ".."
      ${AndIf} $4 != $1
        StrCpy $0 0
        ${ExitDo}
      ${EndIf}
      FindNext $3 $4
    ${Loop}
    FindClose $3
  ${EndIf}
  ClearErrors
  Pop $4
  Pop $3
  Exch $0
  Exch
  Pop $2
  Exch
  Pop $1
FunctionEnd

; Push path; Call; Pop "" or why it could not be created locked down.
Function SLD_CreateLockedDir
  Exch $1
  Push $0
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $0 ""
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "${SLD_LOCKED_DIR_SDDL}", i 1, *p .r2, p 0) i .r3'
  ${If} $3 = 0
    StrCpy $0 "the permissions for $1 could not be prepared"
  ${Else}
    ; SECURITY_ATTRIBUTES {nLength, lpSecurityDescriptor, bInheritHandle};
    ; 12 bytes because NSIS installers are 32-bit
    System::Call '*(i 12, p r2, i 0) p .r4'
    System::Call 'kernel32::CreateDirectoryW(w r1, p r4) i .r3 ?e'
    Pop $5 ; GetLastError
    System::Free $4
    System::Call 'kernel32::LocalFree(p r2) p'
    ${If} $3 = 0
      ${If} $5 = 183 ; ERROR_ALREADY_EXISTS
        StrCpy $0 "$1 was created by someone else during the installation"
      ${Else}
        StrCpy $0 "$1 could not be created (error $5)"
      ${EndIf}
    ${Else}
      Push "contents"
      Push $1
      Call SLD_DirProblem
      Pop $0
    ${EndIf}
  ${EndIf}
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Exch $0
  Exch
  Pop $1
FunctionEnd

; Push base; Push path; Call; Pop "" or a reason. Creates path and every
; folder between base and path, each with the locked descriptor.
;
; base is the deepest folder SLD_CheckInstallDir judged; nothing below it may
; exist. Anything that does was made by somebody else after the check - while
; the warning was on screen, or after SLD_PrepareInstallDir removed it - and
; is never used, since creating our folders beneath it would leave the whole
; installation under its owner's control.
Function SLD_CreateLockedBelow
  Exch $1
  Exch
  Exch $2
  Push $0
  Push $3
  StrCpy $0 ""
  ${If} $1 != $2
    Push $1
    Call SLD_ParentOf
    Pop $3
    ${If} $3 == ""
      StrCpy $0 "$1 is not inside $2"
    ${Else}
      Push $2
      Push $3
      Call SLD_CreateLockedBelow
      Pop $0
    ${EndIf}
    ${If} $0 == ""
      Push $1
      Call SLD_CreateLockedDir
      Pop $0
    ${EndIf}
  ${EndIf}
  Pop $3
  Exch $0
  Exch
  Pop $2
  Exch
  Pop $1
FunctionEnd

; Push InstallLocation; Push UninstallString; Call; Pop "" if electron-builder
; may run that uninstaller elevated (uninstallOldVersion in installUtil.nsh),
; or the reason it must not. It runs the quoted part of UninstallString and
; points it at InstallLocation, which it then deletes recursively, so both
; must be out of reach of other accounts - and must exist, or anyone allowed
; to create them could.
Function SLD_UninstallerProblem
  Exch $1
  Exch
  Exch $2
  Push $0
  Push $3
  Push $4
  Push $5
  StrCpy $0 ""

  ; Same extraction as the template's GetInQuotes: between the first two
  ; quotes. Without them it runs nothing.
  StrLen $5 $1
  StrCpy $4 0
  ${Do}
    ${If} $4 >= $5
      Goto sld_up_done
    ${EndIf}
    StrCpy $3 $1 1 $4
    ${If} $3 == '"'
      ${ExitDo}
    ${EndIf}
    IntOp $4 $4 + 1
  ${Loop}
  IntOp $4 $4 + 1
  StrCpy $1 $1 "" $4
  StrLen $5 $1
  StrCpy $4 0
  ${Do}
    ${If} $4 >= $5
      Goto sld_up_done
    ${EndIf}
    StrCpy $3 $1 1 $4
    ${If} $3 == '"'
      ${ExitDo}
    ${EndIf}
    IntOp $4 $4 + 1
  ${Loop}
  StrCpy $1 $1 $4

  Push $1
  Call SLD_NormalizePath
  Pop $1
  ${If} $1 == ""
    StrCpy $0 "the previous uninstaller is not on a local drive"
    Goto sld_up_done
  ${EndIf}

  Push $1
  Call SLD_ParentOf
  Pop $3
  System::Call 'kernel32::GetFileAttributesW(w r3) i .r4'
  ${If} $4 = -1
    StrCpy $0 "the folder of the previous installation, $3, no longer exists"
    Goto sld_up_done
  ${EndIf}
  Push "contents"
  Push $3
  Call SLD_DirProblem
  Pop $0
  ${If} $0 != ""
    Goto sld_up_done
  ${EndIf}
  Push "contents"
  Push $1
  Call SLD_DirProblem
  Pop $0
  ${If} $0 != ""
    Goto sld_up_done
  ${EndIf}
  Push $3
  Call SLD_AncestorsProblem
  Pop $0
  ${If} $0 != ""
    Goto sld_up_done
  ${EndIf}
  ${If} $3 != $SLD_TrustedTree
    Push $3
    Call SLD_TreeProblem
    Pop $0
    ${If} $0 != ""
      Goto sld_up_done
    ${EndIf}
  ${EndIf}

  ${If} $2 != ""
    Push $2
    Call SLD_NormalizePath
    Pop $2
    ${If} $2 == ""
      StrCpy $0 "the previous installation is not on a local drive"
      Goto sld_up_done
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w r2) i .r4'
    ${If} $4 = -1
      StrCpy $0 "the previous installation folder, $2, no longer exists"
      Goto sld_up_done
    ${EndIf}
    Push "contents"
    Push $2
    Call SLD_DirProblem
    Pop $0
    ${If} $0 != ""
      Goto sld_up_done
    ${EndIf}
    Push $2
    Call SLD_AncestorsProblem
    Pop $0
    ${If} $0 != ""
      Goto sld_up_done
    ${EndIf}
    ${If} $2 != $SLD_TrustedTree
    ${AndIf} $2 != $3
      Push $2
      Call SLD_TreeProblem
      Pop $0
    ${EndIf}
  ${EndIf}

sld_up_done:
  Pop $5
  Pop $4
  Pop $3
  Exch $0
  Exch
  Pop $2
  Exch
  Pop $1
FunctionEnd

; Read-only, apart from normalizing $INSTDIR. Decides $SLD_InstDirAction and
; $SLD_RemovableTop, and asks before installing under a parent that other
; accounts can rename or re-permission (refuses when silent).
Function SLD_CheckInstallDir
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6

  Push $INSTDIR
  Call SLD_NormalizePath
  Pop $0
  StrLen $1 $0
  ${If} $1 <= 3
    !insertmacro SLD_Fatal "Streamlabs Desktop must be installed into a folder on a local drive.$\r$\n$\r$\n$INSTDIR cannot be used."
  ${EndIf}
  StrCpy $INSTDIR $0

  StrCpy $SLD_RemovableTop ""
  StrCpy $3 1 ; will $INSTDIR be gone or empty once SLD_PrepareInstallDir is done
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r1'
  ${If} $1 = -1
    StrCpy $SLD_InstDirAction "create"
  ${Else}
    IntOp $2 $1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
    IntOp $4 $1 & 0x10  ; FILE_ATTRIBUTE_DIRECTORY
    ${If} $2 <> 0
      StrCpy $SLD_InstDirAction "unlink"
    ${ElseIf} $4 = 0
      !insertmacro SLD_Fatal "$INSTDIR is a file, not a folder."
    ${Else}
      Push "contents"
      Push $INSTDIR
      Call SLD_DirProblem
      Pop $2
      ${If} $2 == ""
        ; Extraction writes into whatever is already in there.
        Push $INSTDIR
        Call SLD_TreeProblem
        Pop $2
        ${If} $2 == ""
          StrCpy $SLD_TrustedTree $INSTDIR
        ${EndIf}
      ${EndIf}
      ${If} $2 == ""
        StrCpy $SLD_InstDirAction "keep"
        StrCpy $3 0
      ${Else}
        DetailPrint "Not using the existing $INSTDIR as it is: $2"
        StrCpy $SLD_InstDirAction "quarantine"
        ; if it is not empty, what we move aside stays next to it
        Push $INSTDIR
        Push ""
        Call SLD_HasOnlyEntry
        Pop $3
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; Parents that hold nothing but the way to $INSTDIR can be removed and
  ; recreated locked down. That covers the ones .onInit's SetOutPath $INSTDIR
  ; creates for /D= with inherited permissions, and the ones made with the
  ; folder browser's "Make New Folder" (also elevated). Find the highest one
  ; that is untrusted; everything from $INSTDIR up to it gets rebuilt.
  StrCpy $4 $INSTDIR
  ${DoWhile} $3 = 1
    Push $4
    Call SLD_ParentOf
    Pop $5
    StrLen $6 $5
    ${If} $6 <= 3 ; never the root
      ${ExitDo}
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w r5) i .r1'
    ${If} $1 <> -1
      IntOp $2 $1 & 0x400
      ${If} $2 <> 0
        ${ExitDo}
      ${EndIf}
      IntOp $6 $6 + 1
      StrCpy $2 $4 "" $6
      Push $5
      Push $2
      Call SLD_HasOnlyEntry
      Pop $3
      ${If} $3 = 1
        Push "ancestor"
        Push $5
        Call SLD_DirProblem
        Pop $2
        ${If} $2 != ""
          StrCpy $SLD_RemovableTop $5
        ${EndIf}
      ${EndIf}
    ${EndIf}
    StrCpy $4 $5
  ${Loop}

  ; The deepest parent that will still be there when SLD_PrepareInstallDir
  ; creates the rest. Only it and what is above it are judged below; every
  ; folder beneath it must then be created by us (SLD_CreateLockedBelow).
  ${If} $SLD_RemovableTop != ""
    Push $SLD_RemovableTop
    Call SLD_ParentOf
    Pop $SLD_CreateBase
  ${Else}
    StrCpy $SLD_CreateBase $INSTDIR
    ${Do}
      Push $SLD_CreateBase
      Call SLD_ParentOf
      Pop $SLD_CreateBase
      ${If} $SLD_CreateBase == ""
        ${ExitDo}
      ${EndIf}
      System::Call 'kernel32::GetFileAttributesW(w "$SLD_CreateBase") i .r1'
      ${If} $1 <> -1
        ${ExitDo}
      ${EndIf}
    ${Loop}
  ${EndIf}
  ${If} $SLD_CreateBase == ""
    !insertmacro SLD_Fatal "The drive for $INSTDIR does not exist."
  ${EndIf}

  StrCpy $SLD_AcceptedUnsafe 0
  ${If} $SLD_RemovableTop != ""
    Push $SLD_RemovableTop
  ${Else}
    Push $INSTDIR
  ${EndIf}
  Call SLD_AncestorsProblem
  Pop $2
  ${If} $2 != ""
    DetailPrint "Unprotected installation location: $2"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
      "Streamlabs Desktop is about to be installed into:$\r$\n$INSTDIR$\r$\n$\r$\nThis location is not protected: $2.$\r$\n$\r$\nAn account without administrator rights could replace Streamlabs Desktop there with a program of its own, which would then run with administrator rights the next time an administrator installs, uninstalls or starts it.$\r$\n$\r$\nWe recommend the default location in Program Files, or a folder that only administrators can change.$\r$\n$\r$\nInstall here anyway?" \
      /SD IDNO IDYES sld_ci_accepted
    SetErrorLevel 2
    Quit
  sld_ci_accepted:
    StrCpy $SLD_AcceptedUnsafe 1
  ${EndIf}

  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Carries out what SLD_CheckInstallDir decided. Ends with $INSTDIR locked
; down, held open without delete sharing, and as the working directory.
Function SLD_PrepareInstallDir
  Push $0
  Push $1

  ; .onInit made $INSTDIR our working directory, which keeps it from being
  ; renamed or removed.
  SetOutPath $PLUGINSDIR

  ${If} $SLD_InstDirAction == "unlink"
    ; RMDir without /r removes the link and leaves its target alone.
    RMDir "$INSTDIR"
  ${ElseIf} $SLD_InstDirAction == "quarantine"
    ; Moved, not repaired in place: handles opened while it was writable
    ; survive a permission change, and so would anything planted inside.
    ; Never RMDir /r: we are elevated, and it would follow a junction inside.
    RMDir "$INSTDIR"
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
    ${If} $0 <> -1
      StrCpy $1 0
      ${Do}
        ClearErrors
        Rename "$INSTDIR" "$INSTDIR.quarantine$1"
        ${IfNot} ${Errors}
          DetailPrint "Moved the unprotected $INSTDIR to $INSTDIR.quarantine$1"
          ${ExitDo}
        ${EndIf}
        IntOp $1 $1 + 1
      ${LoopUntil} $1 >= 10
      ClearErrors
    ${EndIf}
  ${EndIf}
  ${If} $SLD_InstDirAction != "keep"
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
    ${If} $0 <> -1
      !insertmacro SLD_Fatal "$INSTDIR can be changed by accounts that are not administrators, and could not be moved out of the way.$\r$\n$\r$\nClose any program using it, or choose another folder."
    ${EndIf}
  ${EndIf}

  ${If} $SLD_RemovableTop != ""
    StrCpy $0 $INSTDIR
    ${Do}
      Push $0
      Call SLD_ParentOf
      Pop $0
      ${If} $0 == ""
        ${ExitDo}
      ${EndIf}
      RMDir "$0"
      System::Call 'kernel32::GetFileAttributesW(w r0) i .r1'
      ${If} $1 <> -1
        !insertmacro SLD_Fatal "$0 can be changed by accounts that are not administrators, and could not be replaced.$\r$\n$\r$\nChoose another folder."
      ${EndIf}
      ${If} $0 == $SLD_RemovableTop
        ${ExitDo}
      ${EndIf}
    ${Loop}
  ${EndIf}

  ${If} $SLD_InstDirAction != "keep"
    Push $SLD_CreateBase
    Push $INSTDIR
    Call SLD_CreateLockedBelow
    Pop $0
    ${If} $0 != ""
      !insertmacro SLD_Fatal "The installation folder could not be set up safely: $0."
    ${EndIf}
  ${EndIf}

  ; Kept or created, it must pass now.
  Push "contents"
  Push $INSTDIR
  Call SLD_DirProblem
  Pop $0
  ${If} $0 != ""
    !insertmacro SLD_Fatal "The installation folder could not be set up safely: $0."
  ${EndIf}

  ; Without FILE_SHARE_DELETE, so the previous version's uninstaller, which
  ; ends with RMDir /r $INSTDIR, empties the directory but cannot remove it.
  ; If it could, the template's SetOutPath $INSTDIR would recreate it with
  ; inherited permissions. FILE_LIST_DIRECTORY because sharing is only enforced
  ; against handles that have data access.
  ;   0x81       FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES
  ;   3          FILE_SHARE_READ | FILE_SHARE_WRITE; OPEN_EXISTING
  ;   0x02200000 FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
  System::Call 'kernel32::CreateFileW(w "$INSTDIR", i 0x81, i 3, p 0, i 3, i 0x02200000, p 0) p .r0'
  ${If} $0 = -1
  ${OrIf} $0 = 0
    !insertmacro SLD_Fatal "The installation folder $INSTDIR could not be opened."
  ${EndIf}
  StrCpy $SLD_InstDirHandle $0

  ; The chain as it stands now, with $INSTDIR held: the folders we created are
  ; locked, and protected parents cannot have changed since, so this only
  ; fails if something moved underneath us. Skipped when the user already
  ; chose to install under an unprotected parent - it would fail again for
  ; the reason they accepted.
  ${If} $SLD_AcceptedUnsafe != 1
    Push $INSTDIR
    Call SLD_AncestorsProblem
    Pop $0
    ${If} $0 != ""
      !insertmacro SLD_Fatal "The installation folder could not be set up safely: $0."
    ${EndIf}
  ${EndIf}

  SetOutPath $INSTDIR

  Pop $1
  Pop $0
FunctionEnd

!endif ; BUILD_UNINSTALLER
