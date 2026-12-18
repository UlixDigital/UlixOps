"use client";
import { useActionState, useEffect, useRef } from "react";

/** Put back what was typed (not secrets, not one-time codes) after the form was reset. */
function restore(form: HTMLFormElement, data: FormData): void {
  for (const el of Array.from(form.elements)) {
    if (
      !(
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
      ) ||
      !el.name
    )
      continue;
    if (el instanceof HTMLInputElement) {
      if (["password", "hidden", "file", "submit", "button"].includes(el.type)) continue;
      if (el.name === "code") continue; // a one-time code is never reused
      if (el.type === "checkbox" || el.type === "radio") {
        el.checked = data.getAll(el.name).includes(el.value);
        continue;
      }
    }
    const value = data.get(el.name);
    if (typeof value === "string") el.value = value;
  }
}

/**
 * `useActionState` for a `<form action>` that keeps what the person typed when the action returns
 * an error. React 19 resets every uncontrolled field after a form action finishes, so a failed
 * submit used to wipe the whole form (A225). Pass the returned `formRef` to the `<form>`.
 */
type KeepState = {
  error?: string | undefined;
  link?: string | undefined;
  notice?: string | undefined;
};

export function useKeepValues(
  action: (prev: KeepState, form: FormData) => Promise<KeepState>,
  initial: KeepState,
) {
  const formRef = useRef<HTMLFormElement>(null);
  const last = useRef<FormData | null>(null);
  const [state, formAction] = useActionState(async (prev: KeepState, form: FormData) => {
    last.current = form;
    return action(prev, form);
  }, initial);
  useEffect(() => {
    if (state.error && formRef.current && last.current) restore(formRef.current, last.current);
  }, [state]);
  return [state, formAction, formRef] as const;
}
