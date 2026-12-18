"use client";
// FileZilla-style Files connection (A185). Standalone — never uses Overview SSH.
import {
  defaultPortForFilesProtocol,
  type FilesLogonType,
  type FilesProtocol,
  type FilesSftpConnection,
  type FilesSftpConnectionView,
} from "@ulixops/shared";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { saveFilesSftpAction } from "./actions";

const PROTOCOLS: { value: FilesProtocol; label: string }[] = [
  { value: "sftp", label: "SFTP – SSH File Transfer Protocol" },
  { value: "ftp", label: "FTP – File Transfer Protocol" },
  { value: "ftps", label: "FTPS – FTP over explicit TLS" },
];

const LOGONS: {
  value: FilesLogonType | "ask" | "interactive";
  label: string;
  disabled?: boolean;
}[] = [
  { value: "normal", label: "Normal" },
  { value: "ask", label: "Ask for password (coming soon)", disabled: true },
  { value: "interactive", label: "Interactive (coming soon)", disabled: true },
  { value: "key", label: "Key file" },
  { value: "anonymous", label: "Anonymous" },
];

export function FilesSftpSettings({
  siteId,
  kind,
  canWrite,
  initial,
  credentialNames,
}: {
  siteId: string;
  kind: "PRODUCTION" | "STAGING";
  canWrite: boolean;
  initial: FilesSftpConnectionView;
  credentialNames: string[];
}) {
  const [protocol, setProtocol] = useState<FilesProtocol>(initial.protocol ?? "sftp");
  const [logonType, setLogonType] = useState<FilesLogonType>(initial.logonType ?? "normal");
  const [host, setHost] = useState(initial.host ?? "");
  const [port, setPort] = useState(String(initial.port ?? defaultPortForFilesProtocol(protocol)));
  const [user, setUser] = useState(initial.user ?? "");
  const [path, setPath] = useState(initial.path ?? "/");
  const [credentialRef, setCredentialRef] = useState(
    initial.credentialRef ?? credentialNames[0] ?? "",
  );
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [current, setCurrent] = useState(initial);
  // Collapse when already connected so the browser gets the viewport; expand to set up.
  const [open, setOpen] = useState(!initial.enabled);

  const onProtocolChange = (next: FilesProtocol) => {
    setProtocol(next);
    setPort(String(defaultPortForFilesProtocol(next)));
    if (next !== "sftp" && logonType === "key") setLogonType("normal");
  };

  const onLogonChange = (next: FilesLogonType) => {
    setLogonType(next);
    if (next === "anonymous") setUser("anonymous");
  };

  const save = () => {
    setError(null);
    setSaved(null);
    start(async () => {
      const portNum = Number.parseInt(port, 10);
      const base = {
        protocol,
        host: host.trim(),
        port: Number.isFinite(portNum) ? portNum : defaultPortForFilesProtocol(protocol),
        user: logonType === "anonymous" ? "anonymous" : user.trim(),
        path: path.trim() || "/",
      };
      let connection: FilesSftpConnection;
      if (logonType === "key") {
        if (protocol !== "sftp") {
          setError("Key file logon is only available for SFTP.");
          return;
        }
        if (!credentialRef) {
          setError("Choose a vault SSH key.");
          return;
        }
        connection = { ...base, logonType: "key", credentialRef };
      } else if (logonType === "anonymous") {
        connection = { ...base, logonType: "anonymous", user: "anonymous" };
      } else {
        if (!password && !current.passwordSet) {
          setError("Enter the password (Normal logon).");
          return;
        }
        connection = {
          ...base,
          logonType: "normal",
          ...(password ? { password } : {}),
        };
      }
      const res = await saveFilesSftpAction({ siteId, kind, connection });
      if (!res.ok) {
        setError("Could not save connection. Check host, port, user, path and password/key.");
        return;
      }
      setCurrent(res.data);
      setProtocol(res.data.protocol ?? protocol);
      setLogonType(res.data.logonType);
      setPassword("");
      setSaved("Connection saved. Open the folder below to browse.");
      if (res.data.enabled) setOpen(false);
    });
  };

  const clear = () => {
    setError(null);
    setSaved(null);
    start(async () => {
      const res = await saveFilesSftpAction({ siteId, kind, connection: null });
      if (!res.ok) {
        setError("Could not clear the Files connection.");
        return;
      }
      setCurrent(res.data);
      setPassword("");
      setSaved("Files connection cleared.");
      setOpen(true);
    });
  };

  const statusLabel = current.enabled
    ? `connected · ${current.protocol ?? "sftp"} · ${current.host}${
        current.logonType === "normal"
          ? " · normal"
          : current.logonType === "key"
            ? " · key file"
            : " · anonymous"
      }`
    : "not configured";

  return (
    <div className="rounded-md border">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/40"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 text-sm font-medium">
          Files connection
          <span
            className={
              current.enabled
                ? "ml-2 text-xs font-normal text-success"
                : "ml-2 text-xs font-normal text-muted-foreground"
            }
          >
            {statusLabel}
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{open ? "Hide" : "Show"}</span>
      </button>
      {open ? (
        <div className="grid gap-3 border-t p-3">
          <p className="text-xs text-muted-foreground">
            Same idea as FileZilla Site Manager: protocol, host, port, logon type, user, and
            password or key. This is separate from Overview SSH. Passwords are sealed in the vault
            and never shown again. Ask for password / Interactive are coming later.
          </p>
          {canWrite ? (
            <>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="files-protocol">Protocol</Label>
                  <Select
                    id="files-protocol"
                    value={protocol}
                    onChange={(e) => onProtocolChange(e.target.value as FilesProtocol)}
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="files-host">Host</Label>
                  <Input
                    id="files-host"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="example.sftp.wpengine.com"
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="files-port">Port</Label>
                  <Input
                    id="files-port"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="files-logon">Logon type</Label>
                  <Select
                    id="files-logon"
                    value={logonType}
                    onChange={(e) => onLogonChange(e.target.value as FilesLogonType)}
                  >
                    {LOGONS.map((l) => (
                      <option
                        key={l.value}
                        value={l.value}
                        disabled={l.disabled || (l.value === "key" && protocol !== "sftp")}
                      >
                        {l.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="files-user">User</Label>
                  <Input
                    id="files-user"
                    value={logonType === "anonymous" ? "anonymous" : user}
                    onChange={(e) => setUser(e.target.value)}
                    disabled={logonType === "anonymous"}
                    placeholder="install-user"
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="files-path">Default remote path</Label>
                  <Input
                    id="files-path"
                    value={path}
                    onChange={(e) => setPath(e.target.value)}
                    placeholder="/"
                    className="font-mono text-sm"
                    autoComplete="off"
                  />
                </div>
                {logonType === "normal" ? (
                  <div className="grid gap-1.5 md:col-span-2">
                    <Label htmlFor="files-password">
                      Password
                      {current.passwordSet ? (
                        <span className="ml-2 font-normal text-muted-foreground">
                          (saved — leave blank to keep)
                        </span>
                      ) : null}
                    </Label>
                    <Input
                      id="files-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder={current.passwordSet ? "••••••••" : undefined}
                    />
                  </div>
                ) : null}
                {logonType === "key" ? (
                  <div className="grid gap-1.5 md:col-span-2">
                    <Label htmlFor="files-key">Key file (vault SSH key)</Label>
                    <Select
                      id="files-key"
                      value={credentialRef}
                      onChange={(e) => setCredentialRef(e.target.value)}
                    >
                      {credentialNames.length === 0 ? (
                        <option value="">No vault keys</option>
                      ) : (
                        credentialNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))
                      )}
                    </Select>
                  </div>
                ) : null}
              </div>
              {error && <Notice tone="error">{error}</Notice>}
              {saved && <Notice>{saved}</Notice>}
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={pending} onClick={save}>
                  {pending ? "Saving…" : "Save connection"}
                </Button>
                {current.enabled ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={clear}
                  >
                    Clear connection
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <Notice>Only Admins can change the Files connection.</Notice>
          )}
        </div>
      ) : null}
    </div>
  );
}
