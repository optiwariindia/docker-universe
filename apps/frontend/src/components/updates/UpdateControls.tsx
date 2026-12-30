import * as React from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  HelpCircle,
  XCircle,
} from 'lucide-react';
import type { UpdateStatus } from '@docker-universe/shared';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/Dialog';

export function UpdateStatusBadge({
  status,
  error,
}: {
  status?: UpdateStatus;
  error?: string;
}): React.ReactElement | null {
  if (!status) return null;

  switch (status) {
    case 'update-available':
      return (
        <Badge variant="warning" title="A newer manifest digest exists in the registry">
          <ArrowUpCircle className="h-3 w-3" />
          Update Available
        </Badge>
      );
    case 'up-to-date':
      return (
        <Badge variant="success" title="Matches remote registry manifest digest">
          <CheckCircle2 className="h-3 w-3" />
          Up to Date
        </Badge>
      );
    case 'local-only':
      return (
        <Badge variant="muted" title={error || 'Locally built image (no registry digest)'}>
          Local Only
        </Badge>
      );
    case 'error':
      return (
        <Badge variant="danger" title={error || 'Registry check failed'}>
          <XCircle className="h-3 w-3" />
          Check Failed
        </Badge>
      );
    default:
      return (
        <Badge variant="muted" title={error || 'Update status unknown'}>
          <HelpCircle className="h-3 w-3" />
          Unknown
        </Badge>
      );
  }
}

interface ConfirmUpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  targetLabel: string;
  description: string;
  confirmLabel: string;
  isLoading?: boolean;
  onConfirm: () => void;
}

export function ConfirmUpdateDialog({
  open,
  onOpenChange,
  title,
  targetLabel,
  description,
  confirmLabel,
  isLoading = false,
  onConfirm,
}: ConfirmUpdateDialogProps): React.ReactElement {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <DialogTitle>{title}</DialogTitle>
          </div>
          <DialogDescription className="pt-2">
            Target:{' '}
            <span className="font-mono font-semibold text-sky-300">{targetLabel}</span>
          </DialogDescription>
        </DialogHeader>
        <p className="mt-3 text-sm text-slate-300">{description}</p>
        <div className="mt-6 flex justify-end gap-2.5">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button type="button" variant="warning" onClick={onConfirm} disabled={isLoading}>
            <ArrowUpCircle className="h-4 w-4" />
            {isLoading ? 'Updating...' : confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
