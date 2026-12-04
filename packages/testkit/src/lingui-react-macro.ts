import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { t } from "./lingui-core-macro.js";

/** `useLingui` from the macro package, as a test runs it: English text and the shared `i18n`. */
export function useLingui() {
  return { t, i18n, _: i18n._.bind(i18n) };
}

/**
 * `<Trans>` before the macro compiles it. A test renders the source locale — the English the app
 * is written in — because there is no compiled catalog element to render. Without this the macro
 * import is `undefined`, and a component that uses `<Trans>` cannot be rendered in a test at all.
 *
 * The children are returned as they are rather than wrapped: a component may return any node, so
 * this needs no copy of React, which this package deliberately does not depend on.
 */
export function Trans(props: {
  children?: ReactNode;
  message?: string;
  id?: string;
  values?: Record<string, unknown>;
}): ReactNode {
  const message = props.message ?? props.id;
  if (message !== undefined) return t({ message, values: props.values });
  return props.children ?? null;
}

type Forms = Record<string, ReactNode> & {
  value?: number | string;
  one?: ReactNode;
  other?: ReactNode;
};

/**
 * `<Plural>` with the rule the runtime uses: an exact `=n` form wins, then the singular form,
 * then `other`. A test has only the forms the component wrote.
 */
export function Plural(props: Forms): ReactNode {
  const count = Number(props.value ?? 0);
  return props[`=${count}`] ?? (count === 1 ? props.one : undefined) ?? props.other ?? null;
}

/** `<Select>`: the form the value names, else `other`. */
export function Select(props: Forms): ReactNode {
  return props[String(props.value ?? "")] ?? props.other ?? null;
}

export const SelectOrdinal = Plural;
