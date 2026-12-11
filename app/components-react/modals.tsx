import React from 'react';
import { Services } from './service-provider';
import { Modal, Button, message } from 'antd';
import Utils from '../services/utils';
import { ModalFuncProps } from 'antd/lib/modal';
import { $t } from '../services/i18n';
import { TextInput } from './shared/inputs/TextInput';
import Form, { useForm } from './shared/inputs/Form';
import { Observable, Subject } from 'rxjs';
import { FormProps } from 'antd/es';
import { ModalLayout } from './shared/ModalLayout';
import styles from './shared/Modals.m.less';
import { useSubscription } from './hooks/useSubscription';
import cx from 'classnames';

/**
 * Show an Confirmation modal and return a Promise<confirmed: boolean>
 * Uses Modal.confirm under the hood
 *
 * @example
 * confirmAsync('Confirm me')
 * .then(confirmed => console.log(confirmed ? 'Confirmed' : 'Canceled'))
 *
 */
export function confirmAsync(
  p: Omit<ModalFuncProps, 'afterClose' | 'onOk' | 'onCancel'> | string,
): Promise<boolean> {
  const { WindowsService } = Services;
  const modalProps = typeof p === 'string' ? { title: p } : p;
  WindowsService.updateStyleBlockers(Utils.getWindowId(), true);
  return new Promise(resolve => {
    Modal.confirm({
      ...modalProps,
      afterClose: () => {
        WindowsService.updateStyleBlockers(Utils.getWindowId(), false);
      },
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
    fixBodyWidth();
  });
}

/**
 * The asynchronous alternative for Windows.alert
 * Uses Modal.info under the hood
 * @example
 * alert('This is Alert').then(() => console.log('Alert closed'))
 *
 */
export function alertAsync(
  p: (Omit<ModalFuncProps, 'afterClose'> | string) & { afterCloseFn?: () => void },
): Promise<void> {
  const modalProps = typeof p === 'string' ? { title: p } : p;
  const { WindowsService } = Services;
  WindowsService.updateStyleBlockers(Utils.getWindowId(), true);
  return new Promise(resolve => {
    Modal.confirm({
      okText: $t('Close'),
      cancelButtonProps: { style: { display: 'none' } },
      okButtonProps: { type: 'default' },
      zIndex: Number(styles.alertModalZIndex),
      ...modalProps,
      afterClose: () => {
        WindowsService.updateStyleBlockers(Utils.getWindowId(), false);

        if (p?.afterCloseFn) {
          p.afterCloseFn();
        }

        resolve();
      },
    });
    fixBodyWidth();
  });
}

/**
 * Async version of window.prompt
 *
 */
export function promptAsync(
  p: (ModalFuncProps & { placeholder?: string }) | string,
  value: string = '',
): Promise<string> {
  const { WindowsService } = Services;
  const modalProps = typeof p === 'string' ? { title: p } : p;
  WindowsService.updateStyleBlockers(Utils.getWindowId(), true);

  return new Promise<string>(resolve => {
    const formValues = { prompt: value };

    function onValuesChange(values: Record<string, unknown>) {
      Object.assign(formValues, values);
    }

    function onFinish() {
      resolve(formValues.prompt);
      dialog.destroy();
    }

    const submitEmitter = new Subject();

    const dialog = Modal.info({
      centered: true,
      icon: null,
      ...modalProps,
      content: (
        <DefaultPromptForm
          values={formValues}
          onValuesChange={onValuesChange}
          onFinish={onFinish}
          submitEmitter={submitEmitter}
        />
      ),
      afterClose: () => {
        WindowsService.updateStyleBlockers(Utils.getWindowId(), false);
      },
      onOk: () => {
        submitEmitter.next();
        return true;
      },
    });
    fixBodyWidth();
  });
}

export function promptAction(p: {
  title: string;
  message: string;
  btns?: { text: string; fn?: () => void }[];
  btnText?: string;
  btnType?: 'default' | 'primary';
  cancelBtnPosition?: 'left' | 'right' | 'none';
  cancelBtnText?: string;
  fn?(): void | ((props: any) => unknown | void) | Promise<void>;
  cancelFn?(): void | ((props?: any) => unknown | void) | Promise<unknown> | Promise<void>;
  icon?: React.ReactNode;
  secondaryActionText?: string;
  secondaryActionFn?: () => unknown;
  maskClosable?: boolean;
  type?: 'info' | 'success' | 'error' | 'warn' | 'warning' | 'confirm';
}) {
  return alertAsync({
    bodyStyle: { padding: '24px' },
    className: styles.actionModal,
    type: p.type ?? 'confirm',
    title: p.title,
    content: p.message,
    icon: p.icon ? <span className={styles.actionModalIcon}>{p.icon}</span> : undefined,
    closable: true,
    maskClosable: p.maskClosable ?? true,
    cancelButtonProps: { style: { display: 'none' } },
    okButtonProps: { style: { display: 'none' } },
    modalRender: node => (
      <ModalLayout
        footer={
          <Form layout={'inline'} className={styles.actionModalFooter}>
            {!p.cancelBtnPosition ||
              (p.cancelBtnPosition && p.cancelBtnPosition === 'left' && (
                <Button onClick={() => submit(p?.cancelFn)}>{p.cancelBtnText ?? $t('Skip')}</Button>
              ))}
            {p.secondaryActionFn && p.secondaryActionText && (
              <Button onClick={() => submit(p?.secondaryActionFn)}>{p.secondaryActionText}</Button>
            )}
            <Button type={p?.btnType ?? 'primary'} onClick={() => submit(p?.fn)}>
              {p.btnText}
            </Button>
            {p.cancelBtnPosition && p.cancelBtnPosition === 'right' && (
              <Button onClick={() => submit(p?.cancelFn)}>{p.cancelBtnText ?? $t('Skip')}</Button>
            )}
          </Form>
        }
      >
        {node}
      </ModalLayout>
    ),
    width: 600,
  });
}

export function alertInfo({
  name,
  text,
  duration,
}: {
  name: string;
  text: string;
  duration?: number;
}) {
  message.info({
    key: name,
    icon: <i className={cx('icon-information', styles.alertIcon)} />,
    content: <AlertContent name={name} message={text} />,
    className: styles.infoAlert,
    onClick: () => message.destroy(name),
    duration,
  });
}

export function alertError({
  name,
  text,
  duration,
}: {
  name: string;
  text: string;
  duration?: number;
}) {
  message.error({
    key: name,
    content: <AlertContent name={name} message={text} />,
    className: styles.errorAlert,
    onClick: () => message.destroy(name),
    duration,
  });
}

export function AlertContent(p: { name: string; message: string }) {
  return (
    <div className={styles.alertContent} data-name={p.name}>
      <div>{p.message}</div>
      <i className="icon-close" />
    </div>
  );
}

export function DefaultPromptForm(
  p: {
    values: { prompt: string };
    submitEmitter: Observable<unknown>;
  } & Pick<FormProps, 'onValuesChange' | 'onFinish'>,
) {
  const form = useForm();

  useSubscription(p.submitEmitter, () => {
    onFinish();
  });

  function onChange(newVal: string) {
    const values = { prompt: newVal };
    p.onValuesChange && p.onValuesChange(values, values);
  }

  async function onFinish() {
    try {
      await form.validateFields();
      p.onFinish && p.onFinish(p.values);
    } catch (e: unknown) {}
  }

  return (
    <Form name="prompt" form={form}>
      <TextInput name="prompt" value={p.values.prompt} onChange={onChange} nowrap />
    </Form>
  );
}

/**
 * The Antd lib adds additional styles to body most likely to handle scrollbars
 * these styles add additional width that makes the window looks junkie
 * Just remove these styles with this function after each modal show
 */
function fixBodyWidth() {
  setTimeout(() => {
    document.querySelector('body')!.setAttribute('style', '');
  });
}

function submit(fn?: void | ((props?: any) => unknown) | undefined) {
  Modal.destroyAll();
  if (fn) {
    fn();
  }
}
