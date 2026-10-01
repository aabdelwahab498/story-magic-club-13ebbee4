import { useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const DOWNGRADE_PHRASE = "DOWNGRADE NOW";

export type DowngradeTarget = {
  id: string;
  user_id: string;
  plan_tier: string;
  email?: string | null;
};

type Props = {
  target: DowngradeTarget | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (target: DowngradeTarget) => void;
};

const ImmediateDowngradeDialog = ({ target, busy, onCancel, onConfirm }: Props) => {
  const [phrase, setPhrase] = useState("");
  useEffect(() => setPhrase(""), [target?.id]);
  const matches = phrase === DOWNGRADE_PHRASE;

  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o && !busy) onCancel(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="h-5 w-5" /> Immediate downgrade to Free
          </DialogTitle>
          <DialogDescription>
            This is NOT cancel-at-period-end. It takes effect the moment you confirm.
          </DialogDescription>
        </DialogHeader>
        {target && (
          <div className="space-y-3 text-sm">
            <dl className="rounded-lg border border-border p-3 space-y-1">
              <div>
                <dt className="text-xs text-muted-foreground">Target account</dt>
                <dd className="font-mono break-all" data-testid="downgrade-target-id">
                  {target.email ? `${target.email} (${target.user_id})` : target.user_id}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Current paid plan</dt>
                <dd className="font-bold capitalize">{target.plan_tier}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Action</dt>
                <dd className="font-bold">Immediate downgrade to Free</dd>
              </div>
            </dl>
            <ul className="list-disc ps-5 space-y-1 text-destructive">
              <li>Paid access ends immediately.</li>
              <li>Credit entitlement changes to Free plan semantics; paid credits end.</li>
              <li>The paid subscription row is superseded and an audit entry is recorded.</li>
            </ul>
            <label className="block space-y-1">
              <span className="text-xs">
                Type <span className="font-mono font-bold">{DOWNGRADE_PHRASE}</span> to confirm
              </span>
              <Input
                aria-label="Confirmation phrase"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                autoComplete="off"
              />
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Keep subscription</Button>
          <Button
            variant="destructive"
            disabled={!matches || busy}
            onClick={() => target && matches && onConfirm(target)}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Downgrade to Free Now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ImmediateDowngradeDialog;
