"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { emailReportAction } from "../actions";

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_EACH = 10;
const MAX_TOTAL = 20;

/** "a@x.com, b@y.com" (or semicolons / new lines) to a clean list. */
function parseAddresses(value: string): string[] {
  return [...new Set(value.split(/[\s,;]+/).filter(Boolean))];
}

const inputClass =
  "w-full rounded-lg border bg-background/60 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function EmailReportForm({ reportId }: { reportId: string }) {
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function send() {
    setMessage(null);
    const lists = { to: parseAddresses(to), cc: parseAddresses(cc), bcc: parseAddresses(bcc) };
    if (lists.to.length === 0) {
      setMessage({ ok: false, text: "Enter at least one email address in To." });
      return;
    }
    const bad = [...lists.to, ...lists.cc, ...lists.bcc].find((a) => !EMAIL.test(a));
    if (bad) {
      setMessage({ ok: false, text: `“${bad}” is not a valid email address.` });
      return;
    }
    if (Object.values(lists).some((l) => l.length > MAX_EACH)) {
      setMessage({ ok: false, text: `Up to ${MAX_EACH} addresses in each field.` });
      return;
    }
    if (lists.to.length + lists.cc.length + lists.bcc.length > MAX_TOTAL) {
      setMessage({ ok: false, text: `Up to ${MAX_TOTAL} addresses in total.` });
      return;
    }
    start(async () => {
      const res = await emailReportAction(reportId, lists);
      setMessage(
        res.ok
          ? { ok: true, text: `Sent to ${[...res.to, ...res.cc, ...res.bcc].join(", ")}` }
          : { ok: false, text: res.error },
      );
    });
  }

  return (
    <Card className="glass grid gap-4 p-6">
      <div>
        <h2 className="text-base font-semibold tracking-tight">Email PDF</h2>
        <p className="text-xs text-muted-foreground">
          Sent only to the addresses you enter, never to the Admins automatically. Separate several
          addresses with commas. People in BCC are hidden from everyone else.
        </p>
      </div>
      <div className="grid max-w-xl gap-3">
        <label className="grid gap-1 text-sm">
          <span className="font-medium">To</span>
          <input
            type="text"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="client@example.com, other@example.com"
            autoComplete="off"
            className={inputClass}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">
            CC <span className="font-normal text-muted-foreground">(optional)</span>
          </span>
          <input
            type="text"
            value={cc}
            onChange={(e) => setCc(e.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">
            BCC <span className="font-normal text-muted-foreground">(optional)</span>
          </span>
          <input
            type="text"
            value={bcc}
            onChange={(e) => setBcc(e.target.value)}
            autoComplete="off"
            className={inputClass}
          />
        </label>
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" disabled={pending} onClick={send}>
          {pending ? "Sending…" : "Email report"}
        </Button>
        {message ? (
          <span
            role="status"
            className={message.ok ? "text-xs text-success" : "text-xs text-destructive"}
          >
            {message.text}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
