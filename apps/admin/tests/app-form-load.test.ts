import assert from "node:assert/strict";
import test from "node:test";

import {
  bindAppFormLoader,
  getAppFormSnapshot,
  requestAppForm,
  subscribeAppForm,
} from "../src/common/form/app-form-load.ts";

test("a failed shared form load is not requested again while rendering", async () => {
  let calls = 0;
  bindAppFormLoader(() => {
    calls += 1;
    return Promise.reject(new Error("missing form"));
  });
  let notices = 0;
  subscribeAppForm(() => {
    notices += 1;
  });

  await requestAppForm();
  await requestAppForm();

  assert.equal(calls, 1);
  assert.equal(notices, 1);
  assert.equal(getAppFormSnapshot().published, null);
  assert.equal(getAppFormSnapshot().error?.message, "missing form");
});
