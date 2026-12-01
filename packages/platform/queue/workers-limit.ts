function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000);
}

export function isWorkersPlatformLimitError(error: unknown) {
  const message = errorMessage(error).toLowerCase();
  return (
    message.includes("subrequest") ||
    message.includes("exceeded cpu") ||
    message.includes("cpu time limit") ||
    message.includes("exceeded resource limits") ||
    message.includes("too many requests")
  );
}
