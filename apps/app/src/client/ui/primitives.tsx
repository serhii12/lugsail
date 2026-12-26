// client: the few UI primitives every screen uses. Accessible by default: real buttons,
// visible focus, 44 px touch targets on primary actions.
import { Button as BaseButton } from "@base-ui/react/button";
import * as stylex from "@stylexjs/stylex";
import { type ComponentProps, type ReactNode } from "react";

import { color, font, radius, shadow, space } from "../styles/tokens.stylex.ts";

const styles = stylex.create({
  page: {
    backgroundColor: color.bg,
    color: color.ink,
    fontFamily: font.body,
    fontSize: font.size16,
    lineHeight: 1.6,
    minHeight: "100svh",
    WebkitFontSmoothing: "antialiased",
  },
  column: {
    display: "grid",
    gap: space.s6,
    marginInline: "auto",
    maxWidth: "720px",
    paddingBlock: space.s7,
    paddingInline: space.s4,
  },
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.card,
    boxShadow: shadow.raised,
    display: "grid",
    gap: space.s4,
    padding: space.s5,
  },
  title: {
    fontSize: font.size30,
    fontWeight: 700,
    letterSpacing: "-0.02em",
    lineHeight: 1.15,
  },
  muted: { color: color.ink3, fontSize: font.size14 },
  button: {
    alignItems: "center",
    borderRadius: radius.control,
    borderWidth: 0,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    display: "inline-flex",
    fontFamily: font.body,
    fontSize: font.size14,
    fontWeight: 600,
    gap: space.s2,
    justifyContent: "center",
    minHeight: "44px",
    opacity: { default: 1, ":disabled": 0.6 },
    outlineColor: color.accent,
    outlineOffset: "2px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingInline: space.s4,
  },
  primary: { backgroundColor: color.accent, color: color.onAccent },
  quiet: {
    backgroundColor: "transparent",
    color: color.ink3,
    textDecorationLine: "underline",
    textUnderlineOffset: "3px",
  },
  alert: {
    backgroundColor: color.sunken,
    borderRadius: radius.control,
    color: color.ink2,
    fontSize: font.size14,
    paddingBlock: space.s3,
    paddingInline: space.s4,
  },
});

export const Page = ({ children }: { readonly children: ReactNode }) => (
  <div {...stylex.props(styles.page)}>
    <main {...stylex.props(styles.column)}>{children}</main>
  </div>
);

export const Card = ({ children }: { readonly children: ReactNode }) => (
  <section {...stylex.props(styles.card)}>{children}</section>
);

export const Title = ({ children }: { readonly children: ReactNode }) => (
  <h1 {...stylex.props(styles.title)}>{children}</h1>
);

export const Muted = ({ children }: { readonly children: ReactNode }) => (
  <p {...stylex.props(styles.muted)}>{children}</p>
);

export const Alert = ({ children }: { readonly children: ReactNode }) => (
  <p role="alert" {...stylex.props(styles.alert)}>
    {children}
  </p>
);

type ButtonProps = Omit<ComponentProps<"button">, "className" | "style"> & {
  readonly variant?: "primary" | "quiet";
};

export const Button = ({ variant = "primary", ...props }: ButtonProps) => (
  <BaseButton {...props} {...stylex.props(styles.button, styles[variant])} />
);
