"use client";
import { useActionState, useRef, useState } from "react";
import type { ActionState } from "@/components/action-form";
import { Avatar } from "@/components/avatar";
import { FormPendingOverlay, PendingSubmit } from "@/components/pending-ui";
import { Button } from "@/components/ui/button";
import { removeAvatarAction, setAvatarAction } from "./actions";

const SIZE = 256;

/** Centre-crops to a square and shrinks to 256 px, so any photo ends up well under 100 KB. */
async function shrink(file: File): Promise<File | null> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    SIZE,
    SIZE,
  );
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/webp", 0.85),
  );
  if (!blob || blob.type !== "image/webp") {
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.88),
    );
    return jpeg ? new File([jpeg], "avatar.jpg", { type: "image/jpeg" }) : null;
  }
  return new File([blob], "avatar.webp", { type: "image/webp" });
}

export function AvatarForm({
  userId,
  name,
  email,
  version,
}: {
  userId: string;
  name: string | null;
  email: string;
  version: number;
}) {
  const [state, action] = useActionState<ActionState, FormData>(setAvatarAction, {});
  const [preview, setPreview] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function choose(file: File | undefined) {
    setProblem(null);
    setPrepared(null);
    setPreview(null);
    if (!file) return;
    const small = await shrink(file);
    if (!small) {
      setProblem("That file isn't a picture we can read. Try a PNG, JPEG or WebP.");
      return;
    }
    setPrepared(small);
    setPreview(URL.createObjectURL(small));
  }

  return (
    <form
      action={(form) => {
        if (prepared) form.set("avatar", prepared);
        return action(form);
      }}
      className="grid gap-3"
    >
      <FormPendingOverlay label="Saving picture…" />
      <div className="flex items-center gap-4">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt="New picture preview"
            className="size-20 rounded-full object-cover"
          />
        ) : (
          <Avatar userId={userId} name={name} email={email} version={version} size="lg" />
        )}
        <div className="grid gap-1.5">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            id="avatar-file"
            onChange={(event) => void choose(event.target.files?.[0])}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => input.current?.click()}>
              Choose picture
            </Button>
            {prepared && <PendingSubmit pendingLabel="Saving…">Save picture</PendingSubmit>}
            {version > 0 && !prepared && (
              <Button
                type="button"
                variant="outline"
                disabled={removing}
                onClick={async () => {
                  setRemoving(true);
                  await removeAvatarAction();
                  setRemoving(false);
                }}
              >
                Remove
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            PNG, JPEG or WebP. It's cropped to a square and shrunk for you.
          </p>
        </div>
      </div>
      {(problem || state.error) && (
        <p role="alert" className="text-sm text-destructive">
          {problem ?? state.error}
        </p>
      )}
    </form>
  );
}
