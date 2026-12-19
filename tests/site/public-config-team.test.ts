import assert from "node:assert/strict";
import test from "node:test";
import {
  INQUIRY_EMAIL,
  buildInquiryDraft,
} from "../../src/client/inquiry-draft.ts";
import * as contact from "../../src/content/service-contact.ts";

test("the inquiry address lives in service contact data with its original value", () => {
  assert.equal(contact.INQUIRY_EMAIL, "loganstakely18@gmail.com");
  assert.equal(INQUIRY_EMAIL, contact.INQUIRY_EMAIL);
  const draft = buildInquiryDraft({
    name: "Sam",
    email: "sam@example.com",
    type: "general",
    message: "Hello",
  });
  assert.ok(
    draft.ok && draft.url.startsWith("mailto:loganstakely18@gmail.com?"),
  );
});
