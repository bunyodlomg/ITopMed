/** Shape returned by every server action that backs a form. Messages are i18n keys. */
export interface FormState {
  ok?: boolean;
  message?: string;
  messageValues?: Record<string, string | number>;
  fieldErrors?: Record<string, string>;
  values?: Record<string, string>;
  /** Set on the client only: no internet, the submission was saved on this device and will be sent later. */
  queued?: boolean;
  /** Set with `queued`: the record on this device, so the form can say when the server has it. */
  queuedId?: string;
  /** Changes on every submission so success banners re-render. */
  nonce?: number;
  /** Structured result for specialised UI (e.g. duplicate candidates). Never secrets. */
  data?: Record<string, unknown>;
}

export const initialFormState: FormState = {};
