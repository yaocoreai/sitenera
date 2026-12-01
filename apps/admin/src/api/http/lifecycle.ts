type HttpLifecycleHandlers = {
  onUnauthorized?: (error: unknown) => void;
};

let handlers: HttpLifecycleHandlers = {};

export function configureHttpLifecycle(next: HttpLifecycleHandlers) {
  handlers = next;
  return () => {
    if (handlers === next) handlers = {};
  };
}

export function notifyUnauthorized(error: unknown) {
  handlers.onUnauthorized?.(error);
}
