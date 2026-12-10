import { useEffect, useState } from "react";

type CopyStatus = { readonly kind: "copying" | "copied" | "failed" };

export function useCopyText(text: string | undefined) {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  useEffect(() => {
    if (!status || status.kind === "copying") return;
    const timer = window.setTimeout(() => setStatus(null), 2200);
    return () => window.clearTimeout(timer);
  }, [status]);

  function copy() {
    if (text === undefined || status?.kind === "copying") return;
    setStatus({ kind: "copying" });
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(
        () => setStatus({ kind: "copied" }),
        (error: unknown) => {
          console.error("[renderer] copy text failed", error);
          setStatus({ kind: "failed" });
        },
      );
  }

  return { status: status?.kind, copy };
}
