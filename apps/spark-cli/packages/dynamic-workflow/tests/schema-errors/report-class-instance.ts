// A class instance is not pure data (neither methods nor the prototype cross the JSON boundary) - rejected for report and ask<T> alike.
class Finding {
  constructor(readonly path: string) {}
  describe(): string {
    return this.path;
  }
}

report(new Finding("src/a.ts")); // error
