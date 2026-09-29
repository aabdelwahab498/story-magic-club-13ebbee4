import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Download, ExternalLink, CheckCircle2, AlertCircle, Smartphone, Monitor, Share2 } from "lucide-react";

const PDF_URL = "/test-download.pdf";
const FILE_NAME = "starry-tales-test.pdf";

const DownloadTest = () => {
  const [status, setStatus] = useState<string>("");

  const forceDownload = async () => {
    setStatus("Preparing...");
    try {
      const res = await fetch(PDF_URL, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);

      const inIframe = window.self !== window.top;
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

      if (inIframe || isIOS) {
        // fallback: open in new tab so browser's PDF viewer can save it
        const w = window.open(url, "_blank");
        if (!w) {
          setStatus("The browser blocked the new window — use Open in new tab below.");
        } else {
          setStatus("The file opened in a new tab — use the save button in the PDF viewer.");
        }
      } else {
        const a = document.createElement("a");
        a.href = url;
        a.download = FILE_NAME;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setStatus("✔ Download started — check your Downloads folder.");
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      const err = e as { message?: string } | null;
      setStatus(`Download failed: ${err?.message ?? String(e)}`);
    }
  };

  return (
    <div className="container mx-auto max-w-2xl px-4 py-10">
      <Card className="p-6 space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold">PDF Download Test</h1>
          <p className="text-sm text-muted-foreground">
            Use this page to verify downloads on the customer device. The test file is small and safe.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button onClick={forceDownload} size="lg" className="gap-2">
            <Download className="h-4 w-4" />
            Download test PDF
          </Button>

          <Button asChild variant="outline" size="lg" className="gap-2">
            <a href={PDF_URL} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-4 w-4" />
              Open in new tab
            </a>
          </Button>

          <Button asChild variant="secondary" size="lg" className="gap-2">
            <a href={PDF_URL} download={FILE_NAME}>
              <Download className="h-4 w-4" />
              Direct download link
            </a>
          </Button>
        </div>

        {status && (
          <div className="flex items-start gap-2 rounded-lg border p-3 text-sm">
            {status.startsWith("✔") ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-green-600" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 text-amber-600" />
            )}
            <span>{status}</span>
          </div>
        )}

        <div className="rounded-lg bg-muted/40 p-4 text-xs leading-relaxed text-muted-foreground space-y-2">
          <p><strong>Direct link:</strong> <code className="ltr">{PDF_URL}</code></p>
          <p>If direct download is blocked by an embedded preview or iOS, open it in a new tab and save it there.</p>
        </div>

        {/* User guide */}
        <div className="rounded-xl border p-5 space-y-4">
          <h2 className="text-lg font-semibold">📖 Download guide by device</h2>

          <div className="space-y-3 text-sm">
            <div className="flex items-start gap-3">
              <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <p className="font-medium">iPhone / iPad</p>
                <p className="text-muted-foreground">
                  Tap <strong>Open in new tab</strong>, then use <Share2 className="inline h-3.5 w-3.5 mx-1" /> <strong>Share</strong> ← choose <strong>Save to Files</strong>.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <p className="font-medium">Android</p>
                <p className="text-muted-foreground">
                  اضغط <strong>"تنزيل ملف الاختبار"</strong> ← سيبدأ التنزيل تلقائيًا ← ستجده في تطبيق <strong>Downloads</strong> أو <strong>الملفات</strong>.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <Monitor className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <p className="font-medium">Desktop (Chrome / Edge / Firefox)</p>
                <p className="text-muted-foreground">
                  اضغط <strong>"تنزيل ملف الاختبار"</strong> ← ينزل الملف مباشرة في مجلد <strong>Downloads</strong>.
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 text-sm flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 text-amber-600 shrink-0" />
            <p className="text-amber-800 dark:text-amber-200">
              <strong>Note:</strong> If this succeeds, the same method works for story files. ✅
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
};

export default DownloadTest;
