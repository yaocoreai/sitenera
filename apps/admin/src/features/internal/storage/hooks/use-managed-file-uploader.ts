import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  normalizeDirectoryPath,
  toErrorMessage,
  type StorageVisibility,
} from "../lib/files";
import {
  issueManagedUploadTicket,
  uploadManagedFile,
  type ManagedUploadStatus,
} from "../lib/files-api";
import { t } from "@admin/common/i18n";


const DEFAULT_MAX_CONCURRENT_UPLOADS = 2;
const MAX_CONCURRENT_UPLOADS = 4;

export type ManagedUploadJobStatus =
  "pending" | "paused" | ManagedUploadStatus | "error";

type ManagedUploadRunResult = "success" | "error" | "paused";

type QueuedUploadRun = {
  jobId: string;
  resolve: (result: ManagedUploadRunResult) => void;
};

export type ManagedUploadJob = {
  id: string;
  file: File;
  fileName: string;
  sizeBytes: number;
  progress: number;
  status: ManagedUploadJobStatus;
  errorMessage?: string;
  directory: string;
  visibility: StorageVisibility;
  queryKey: QueryKey;
};

type UseManagedFileUploaderInput = {
  directory: string;
  visibility: StorageVisibility;
  queryKey: QueryKey;
};

export function useManagedFileUploader({
  directory,
  visibility,
  queryKey,
}: UseManagedFileUploaderInput) {
  const queryClient = useQueryClient();
  const [jobs, setJobs] = useState<ManagedUploadJob[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [maxConcurrentUploads, setMaxConcurrentUploadsState] = useState(
    DEFAULT_MAX_CONCURRENT_UPLOADS,
  );

  const jobsRef = useRef<ManagedUploadJob[]>([]);
  const queuedRunsRef = useRef<QueuedUploadRun[]>([]);
  const activeJobsRef = useRef(new Set<string>());
  const controllersRef = useRef(new Map<string, AbortController>());
  const pausedJobsRef = useRef(new Set<string>());
  const maxConcurrentUploadsRef = useRef(DEFAULT_MAX_CONCURRENT_UPLOADS);

  const failedJobs = useMemo(
    () => jobs.filter((job) => job.status === "error"),
    [jobs],
  );

  const finishedJobs = useMemo(
    () =>
      jobs.filter((job) => job.status === "success" || job.status === "error"),
    [jobs],
  );

  const activeJobCount = useMemo(
    () => jobs.filter((job) => isActiveUploadStatus(job.status)).length,
    [jobs],
  );

  useEffect(
    () => () => {
      controllersRef.current.forEach((controller) =>
        controller.abort("upload_cleanup"),
      );
    },
    [],
  );

  const startUpload = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }

    const normalizedDirectory = normalizeDirectoryPath(directory);
    const newJobs = files.map((file) =>
      createUploadJob(file, normalizedDirectory, visibility, queryKey),
    );
    updateJobs((current) => [...newJobs, ...current]);

    notifyBatchResult(
      await Promise.all(newJobs.map((job) => enqueueJob(job.id))),
    );
  };

  const retryJob = async (jobId: string) => {
    const job = findJob(jobId);
    if (!job || job.status !== "error") {
      return;
    }

    patchJob(jobId, {
      status: "pending",
      errorMessage: undefined,
    });
    notifyBatchResult([await enqueueJob(jobId)]);
  };

  const retryFailedJobs = async () => {
    const targets = jobsRef.current.filter((job) => job.status === "error");
    if (targets.length === 0) {
      return;
    }

    updateJobs((current) =>
      current.map((item) =>
        item.status === "error"
          ? {
              ...item,
              status: "pending",
              errorMessage: undefined,
            }
          : item,
      ),
    );
    notifyBatchResult(
      await Promise.all(targets.map((job) => enqueueJob(job.id))),
    );
  };

  const pauseJob = (jobId: string) => {
    const job = findJob(jobId);
    if (!job || isTerminalUploadStatus(job.status) || job.status === "paused") {
      return;
    }

    pausedJobsRef.current.add(jobId);
    patchJob(jobId, {
      status: "paused",
      errorMessage: undefined,
    });

    const queuedRun = dequeueRun(jobId);
    if (queuedRun) {
      queuedRun.resolve("paused");
      syncUploadingState();
      return;
    }

    controllersRef.current.get(jobId)?.abort("upload_paused");
  };

  const resumeJob = async (jobId: string) => {
    const job = findJob(jobId);
    if (!job || job.status !== "paused" || activeJobsRef.current.has(jobId)) {
      return;
    }

    patchJob(jobId, {
      status: "pending",
      errorMessage: undefined,
    });
    notifyBatchResult([await enqueueJob(jobId)]);
  };

  const clearFinishedJobs = () => {
    updateJobs((current) =>
      current.filter(
        (job) => job.status !== "success" && job.status !== "error",
      ),
    );
  };

  const setMaxConcurrentUploads = (value: number) => {
    const nextValue = Math.max(
      1,
      Math.min(MAX_CONCURRENT_UPLOADS, Math.trunc(value)),
    );
    maxConcurrentUploadsRef.current = nextValue;
    setMaxConcurrentUploadsState(nextValue);
    queueMicrotask(() => {
      processQueue();
    });
  };

  const updateJobs = (
    updater: (current: ManagedUploadJob[]) => ManagedUploadJob[],
  ) => {
    setJobs((current) => {
      const next = updater(current);
      jobsRef.current = next;
      return next;
    });
  };

  const findJob = (jobId: string) =>
    jobsRef.current.find((job) => job.id === jobId);

  const patchJob = (jobId: string, patch: Partial<ManagedUploadJob>) => {
    updateJobs((current) =>
      current.map((job) =>
        job.id === jobId
          ? {
              ...job,
              ...patch,
            }
          : job,
      ),
    );
  };

  const enqueueJob = (jobId: string) =>
    new Promise<ManagedUploadRunResult>((resolve) => {
      if (activeJobsRef.current.has(jobId)) {
        resolve("paused");
        return;
      }

      if (queuedRunsRef.current.some((item) => item.jobId === jobId)) {
        resolve("paused");
        return;
      }

      pausedJobsRef.current.delete(jobId);
      queuedRunsRef.current.push({
        jobId,
        resolve,
      });
      syncUploadingState();
      processQueue();
    });

  const dequeueRun = (jobId: string) => {
    const index = queuedRunsRef.current.findIndex(
      (item) => item.jobId === jobId,
    );
    if (index < 0) {
      return null;
    }

    const [run] = queuedRunsRef.current.splice(index, 1);
    return run ?? null;
  };

  const syncUploadingState = () => {
    setIsUploading(
      activeJobsRef.current.size > 0 || queuedRunsRef.current.length > 0,
    );
  };

  const processQueue = () => {
    while (activeJobsRef.current.size < maxConcurrentUploadsRef.current) {
      const nextRun = queuedRunsRef.current.shift();
      if (!nextRun) {
        break;
      }

      const job = findJob(nextRun.jobId);
      if (!job) {
        nextRun.resolve("error");
        continue;
      }

      if (job.status !== "pending") {
        nextRun.resolve(job.status === "paused" ? "paused" : "error");
        continue;
      }

      activeJobsRef.current.add(job.id);
      syncUploadingState();
      void executeJob(job, nextRun);
    }

    syncUploadingState();
  };

  const executeJob = async (job: ManagedUploadJob, run: QueuedUploadRun) => {
    const controller = new AbortController();
    controllersRef.current.set(job.id, controller);

    try {
      const uploadTicket = await issueManagedUploadTicket({
        maxFileSize: Math.max(1, job.file.size),
      });
      await uploadManagedFile(
        {
          directory: job.directory,
          file: job.file,
          visibility: job.visibility,
          deliveryPathConflict: "random-suffix",
        },
        {
          uploadTicket,
          signal: controller.signal,
          onProgress: (progress) => {
            patchJob(job.id, { progress });
          },
          onStatusChange: (status) => {
            patchJob(job.id, { status });
          },
        },
      );

      patchJob(job.id, {
        progress: 100,
        status: "success",
        errorMessage: undefined,
      });
      await queryClient.invalidateQueries({ queryKey: job.queryKey });
      run.resolve("success");
    } catch (error) {
      if (pausedJobsRef.current.has(job.id) || isCanceledUploadError(error)) {
        patchJob(job.id, {
          status: "paused",
          errorMessage: undefined,
        });
        run.resolve("paused");
      } else {
        patchJob(job.id, {
          status: "error",
          errorMessage: toErrorMessage(error, "File upload failed"),
        });
        run.resolve("error");
      }
    } finally {
      controllersRef.current.delete(job.id);
      activeJobsRef.current.delete(job.id);
      pausedJobsRef.current.delete(job.id);
      syncUploadingState();
      processQueue();
    }
  };

  return {
    activeJobCount,
    clearFinishedJobs,
    failedJobs,
    finishedJobs,
    isUploading,
    jobs,
    maxConcurrentUploads,
    pauseJob,
    resumeJob,
    retryFailedJobs,
    retryJob,
    setMaxConcurrentUploads,
    startUpload,
  };
}

function createUploadJob(
  file: File,
  directory: string,
  visibility: StorageVisibility,
  queryKey: QueryKey,
): ManagedUploadJob {
  return {
    id: readUploadJobId(),
    file,
    fileName: file.name,
    sizeBytes: file.size,
    progress: 0,
    status: "pending",
    directory,
    visibility,
    queryKey,
  };
}

function notifyBatchResult(results: ManagedUploadRunResult[]) {
  const successCount = results.filter((result) => result === "success").length;
  const failedCount = results.filter((result) => result === "error").length;
  const totalCount = successCount + failedCount;

  if (totalCount === 0) {
    return;
  }

  if (failedCount === 0) {
    toast.success(
      totalCount > 1
        ? t("Uploaded {successCount} files", { successCount: successCount })
        : t("File uploaded successfully"),
    );
    return;
  }

  if (successCount === 0) {
    toast.error(
      totalCount > 1
        ? t("{failedCount} file uploads failed", { failedCount: failedCount })
        : t("File upload failed"),
    );
    return;
  }

  toast.error(t("{successCount} succeeded, {failedCount} failed", { successCount: successCount, failedCount: failedCount }));
}

function isActiveUploadStatus(status: ManagedUploadJobStatus) {
  return [
    "creating_session",
    "uploading",
    "retrying",
    "completing",
    "aborting",
  ].includes(status);
}

function isTerminalUploadStatus(status: ManagedUploadJobStatus) {
  return status === "success" || status === "error";
}

function isCanceledUploadError(error: unknown) {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = "code" in error ? error.code : undefined;
  return code === "ERR_CANCELED" || code === "ABORT_ERR";
}

function readUploadJobId() {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }

  return `upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
