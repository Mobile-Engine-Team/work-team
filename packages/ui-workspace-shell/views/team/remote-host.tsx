import { useEffect, useRef, useState, type ReactNode } from "react";
import { text, useTeam, useTeamAction } from "./client";
import { connectRemoteHost, teamDesktopBridge } from "./desktop";
import { Action, Field, Input, Modal, Picker } from "./ui";

export function RemoteHost({ label = text("connectRemote"), trigger, finalFocus }: {
  label?: string;
  trigger?: (open: () => void) => ReactNode;
  finalFocus?: () => HTMLElement | null;
} = {}) {
  const { user } = useTeam();
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [auth, setAuth] = useState("password");
  const [password, setPassword] = useState("");
  const [server, setServer] = useState("");
  const serverEdited = useRef(false);
  useEffect(() => {
    let current = true;
    teamDesktopBridge().invoke("team:serverInfo", {}).then((info) => {
      if (current && !serverEdited.current && info.ok) setServer(info.serverUrl);
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  const connect = useTeamAction(async () => {
    try {
      await connectRemoteHost({ host, port: Number(port), username, auth, password, remoteServerUrl: server, userId: user.id });
    } finally { setPassword(""); }
  });
  const begin = () => { connect.reset(); setOpen(true); };
  const close = () => { if (!connect.isPending) { setPassword(""); setOpen(false); } };
  const portNumber = Number(port);
  const canConnect = host.trim() && username.trim() && server.trim() &&
    Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535 && (auth !== "password" || password);
  return <>
    {trigger ? trigger(begin) : <Action onClick={begin}>{label}</Action>}
    {open && <Modal title={trigger ? "连接其他机器或服务器" : text("connectRemote")} className="rt-connect-dialog" finalFocus={finalFocus} onClose={close}>
      {connect.isSuccess ? <>
        <p className="rt-connect-success" role="status">{text("remoteConnected")}</p>
        <footer className="rt-connect-footer"><Action primary onClick={close}>{text("close")}</Action></footer>
      </> : <form onSubmit={(event) => { event.preventDefault(); if (canConnect && !connect.isPending) connect.mutate(); }}>
        <p className="rt-connect-intro">{text("remoteHostHint")}</p>
        <fieldset disabled={connect.isPending} className="rt-connect-fields">
          <div className="rt-connect-host">
            <Field label={text("remoteHost")}><Input value={host} onChange={(e) => setHost(e.target.value)} /></Field>
            <Field label={text("remotePort")}><Input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} /></Field>
          </div>
          <Field label={text("remoteUser")}><Input value={username} onChange={(e) => setUsername(e.target.value)} /></Field>
          <Field label={text("remoteAuth")}><Picker label={text("remoteAuth")} value={auth} onChange={setAuth} disabled={connect.isPending} options={[{value:"password",label:text("remotePasswordAuth")},{value:"key",label:text("remoteKeyAuth")}]} /></Field>
          <Field label={text(auth === "key" ? "remotePassphrase" : "remotePassword")}><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label={text("remoteServer")}><Input value={server} onChange={(e) => { serverEdited.current = true; setServer(e.target.value); }} /></Field>
          <small>{text("remoteServerHint")}</small>
        </fieldset>
        {connect.error && <p role="alert" className="team-error">{connect.error.message}</p>}
        <footer className="rt-connect-footer">
          <Action onClick={close} disabled={connect.isPending}>取消</Action>
          <Action type="submit" primary disabled={connect.isPending || !canConnect}>{text(connect.isPending ? "remoteConnecting" : "connectRemote")}</Action>
        </footer>
      </form>}
    </Modal>}
  </>;
}
