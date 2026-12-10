export type DictationEvent = { readonly id: string } & (
  | { readonly type: "preparing" | "recording" | "done" }
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "level"; readonly value: number }
  | { readonly type: "error"; readonly message: string; readonly keepDraft?: boolean }
);
