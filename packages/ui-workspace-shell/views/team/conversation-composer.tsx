import type { ComponentPropsWithoutRef } from "react";

type FormProps = {as: "form"} & ComponentPropsWithoutRef<"form">;
type PanelProps = {as?: "div"} & ComponentPropsWithoutRef<"div">;

// Each conversation owns its submission and permissions. The input surface
// and action row are shared; participant/model/scope controls are not.
export function ConversationComposer(props: FormProps | PanelProps) {
  if (props.as === "form") {
    const {as: _, className, ...rest} = props;
    return <form {...rest} className={`mw-conversation-composer ${className ?? ""}`}/>;
  }
  const {as: _, className, ...rest} = props;
  return <div {...rest} className={`mw-conversation-composer ${className ?? ""}`}/>;
}

export function ConversationTools({className, ...props}: ComponentPropsWithoutRef<"div">) {
  return <div {...props} className={`mw-conversation-tools ${className ?? ""}`}/>;
}
