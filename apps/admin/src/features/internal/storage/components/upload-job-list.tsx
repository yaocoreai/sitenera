import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";

import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { Progress } from "@admin/common/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";
import { formatBytes } from "@admin/common/utils/format";
import { t, msg } from "@admin/common/i18n";
import type {
  ManagedUploadJob,
  ManagedUploadJobStatus,
} from "../hooks/use-managed-file-uploader";

type UploadJobListProps = {
  activeJobCount: number;
  jobs: ManagedUploadJob[];
  isUploading: boolean;
  maxConcurrentUploads: number;
  onClearFinished: () => void;
  onPause: (jobId: string) => void;
  onResume: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  onRetryFailed: () => void;
  onMaxConcurrentUploadsChange: (value: number) => void;
};

export function UploadJobList({
  activeJobCount,
  jobs,
  isUploading,
  maxConcurrentUploads,
  onClearFinished,
  onPause,
  onResume,
  onRetry,
  onRetryFailed,
  onMaxConcurrentUploadsChange,
}: UploadJobListProps) {
  if (jobs.length === 0) {
    return null;
  }

  const failedCount = jobs.filter((job) => job.status === "error").length;
  const finishedCount = jobs.filter(
    (job) => job.status === "success" || job.status === "error",
  ).length;
  const pausedCount = jobs.filter((job) => job.status === "paused").length;
  const queuedCount = jobs.filter((job) => job.status === "pending").length;

  return (
    <div className="rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="font-medium">{t("Upload jobs")}</div>
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            <span>{t("{count} jobs", { count: jobs.length })}</span>
            <span>{t("{count} active", { count: activeJobCount })}</span>
            <span>{t("{count} queued", { count: queuedCount })}</span>
            <span>{t("{count} completed", { count: finishedCount })}</span>
            {pausedCount > 0 ? <span>{t("{count} paused", { count: pausedCount })}</span> : null}
          </div>
          <div className="text-xs text-muted-foreground">
            {t("Resuming paused or failed jobs uploads only the remaining content when possible.")}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{t("Concurrency")}</span>
            <Select
              value={String(maxConcurrentUploads)}
              onValueChange={(value) =>
                onMaxConcurrentUploadsChange(Number(value))
              }
            >
              <SelectTrigger className="h-8 w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 2, 3, 4].map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {failedCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isUploading}
              onClick={onRetryFailed}
            >
              <RotateCcw className="mr-2 size-4" />
              {t("Retry failed")}</Button>
          ) : null}
          {finishedCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isUploading}
              onClick={onClearFinished}
            >
              <Trash2 className="mr-2 size-4" />
              {t("Clear completed")}</Button>
          ) : null}
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {jobs.map((job) => {
          const statusMeta = getUploadJobStatusMeta(job.status);

          return (
            <div key={job.id} className="rounded-md border p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="truncate font-medium">{job.fileName}</div>
                  <div className="text-xs text-muted-foreground">
                    {formatBytes(job.sizeBytes)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={statusMeta.variant}>
                    <span className="inline-flex items-center gap-1">
                      {statusMeta.icon}
                      {t(statusMeta.label)}
                    </span>
                  </Badge>
                  {canPauseUpload(job.status) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onPause(job.id)}
                    >
                      <Pause className="mr-2 size-4" />
                      {t("Pause")}</Button>
                  ) : null}
                  {job.status === "paused" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onResume(job.id)}
                    >
                      <Play className="mr-2 size-4" />
                      {t("Resume")}</Button>
                  ) : null}
                  {job.status === "error" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isUploading}
                      onClick={() => onRetry(job.id)}
                    >
                      <RotateCcw className="mr-2 size-4" />
                      {t("Retry")}</Button>
                  ) : null}
                </div>
              </div>

              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{job.errorMessage ? t(job.errorMessage) : t(statusMeta.description)}</span>
                  <span>{job.progress}%</span>
                </div>
                <Progress value={job.progress} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function getUploadJobStatusMeta(status: ManagedUploadJobStatus) {
  switch (status) {
    case "pending":
      return {
        description: msg("Waiting to upload"),
        icon: <Loader2 className="size-3 animate-spin" />,
        label: msg("Queued"),
        variant: "outline" as const,
      };
    case "creating_session":
      return {
        description: msg("Creating upload session"),
        icon: <Loader2 className="size-3 animate-spin" />,
        label: msg("Creating session"),
        variant: "secondary" as const,
      };
    case "uploading":
      return {
        description: msg("Uploading content"),
        icon: <Loader2 className="size-3 animate-spin" />,
        label: msg("Uploading"),
        variant: "secondary" as const,
      };
    case "retrying":
      return {
        description: msg("Retrying failed requests"),
        icon: <RotateCcw className="size-3" />,
        label: msg("Retrying"),
        variant: "outline" as const,
      };
    case "paused":
      return {
        description: msg("Paused; resume to upload remaining content"),
        icon: <Pause className="size-3" />,
        label: "Paused",
        variant: "outline" as const,
      };
    case "completing":
      return {
        description: msg("Submitting completion request"),
        icon: <Loader2 className="size-3 animate-spin" />,
        label: msg("Completing"),
        variant: "secondary" as const,
      };
    case "aborting":
      return {
        description: msg("Cleaning up failed session"),
        icon: <Loader2 className="size-3 animate-spin" />,
        label: msg("Cleaning up"),
        variant: "outline" as const,
      };
    case "success":
      return {
        description: msg("Upload successful"),
        icon: <CheckCircle2 className="size-3" />,
        label: msg("Completed"),
        variant: "default" as const,
      };
    case "error":
      return {
        description: "Upload failed",
        icon: <AlertCircle className="size-3" />,
        label: "Failed",
        variant: "destructive" as const,
      };
    default:
      return {
        description: status,
        icon: <AlertCircle className="size-3" />,
        label: status,
        variant: "outline" as const,
      };
  }
}

function canPauseUpload(status: ManagedUploadJobStatus) {
  return [
    "pending",
    "creating_session",
    "uploading",
    "retrying",
    "completing",
    "aborting",
  ].includes(status);
}
