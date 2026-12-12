// Store operations yield SQL results. SQLite resolves them immediately. PostgreSQL
// awaits its driver on the server without changing SQLite's in-process API.
export function flow(work) {
  return (...args) => {
    const steps = work(...args);
    const advance = step => {
      while (!step.done) {
        if (step.value instanceof Promise) {
          return step.value.then(value => advance(steps.next(value)), error => advance(steps.throw(error)));
        }
        step = steps.next(step.value);
      }
      return step.value;
    };
    return advance(steps.next());
  };
}
