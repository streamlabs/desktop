# Windows native dependency pins

A Windows release can opt into producer signing by adding `win64Signed` to the matching entry in
[`repositories.json`](./repositories.json). Leave that field absent on legacy entries. Keep the
existing `archive` template for other platforms. The following example uses placeholders.

```json
{
  "win64Signed": {
    "archive": "color-picker-<version>-win64-signed.tar.gz",
    "sha256": "<whole signed archive SHA-256>",
    "files": {
      "color_picker.node": "<whole signed file SHA-256>"
    }
  }
}
```

Use the producer's immutable archive basename under the entry's existing `url`. Set `version` to
the version in the archive's package.json. Keep the package directory at the archive root.
Record 64 hexadecimal digits per digest, taken from the verified, published release. Use
package-relative paths with forward slashes, matching the exact case in the archive. Include
every Windows PE ending in `.exe`, `.dll`, or `.node` in the archive. The six OBS Project
game-capture files retain their separate [publisher policy](./ci/verify_game_signatures.js)
and must stay out of this inventory.

On Windows, postinstall verifies cached native files and refreshes a mismatch only from the
pinned archive. It verifies the archive before extraction and checks the staged tree before
replacing the current package. Packaging allows Electron Builder to omit pinned files when it
creates the unpacked tree. It verifies the hashes and embedded signatures of the files present
at `afterPack` and requires the same set through `afterSign`. The expected publisher is
Logitech Inc. Only two pinned files in `obs-studio-node` may also retain an embedded Microsoft
Corporation signature, `obs-plugins/64bit/d3dcompiler_47.dll` and `obs-plugins/64bit/dxil.dll`.
A failed check stops the build. To roll back, restore the previous reviewed dependency entry.

The installer retries temporary Windows file locks during replacement and cleanup. If a
failed replacement cannot restore the previous package, the error identifies its backup
directory. After a successful replacement, a cleanup failure reports a warning.

Run `node scripts/windows-signed-deps.test.js` with Node 24 and tar for local fixture checks.
Before enabling a pin, compare the packaged file hashes across two signed Windows builds.
