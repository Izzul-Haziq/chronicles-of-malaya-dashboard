import test from "node:test";
import assert from "node:assert/strict";

import policy from "../lib/policy.js";

const {
    DEFAULT_CONTINUE_URL,
    PolicyError,
    assertKeepsAnAdmin,
    assertNotSelf,
    isAdminProfile,
    parseRequest,
    safeContinueUrl
} = policy;

test("isAdminProfile accepts Role 3 and the legacy Admin flag only", () => {
    assert.equal(isAdminProfile({ Role: 3 }), true);
    assert.equal(isAdminProfile({ Admin: true }), true);
    assert.equal(isAdminProfile({ Role: 2 }), false);
    assert.equal(isAdminProfile({ Role: 1, Admin: false }), false);
    assert.equal(isAdminProfile(null), false);
    assert.equal(isAdminProfile(undefined), false);
});

test("parseRequest rejects unknown or missing actions", () => {
    assert.throws(() => parseRequest(undefined), /Unknown account action/);
    assert.throws(() => parseRequest({ action: "promote" }), /Unknown account action/);
});

test("parseRequest validates the target uid", () => {
    assert.throws(() => parseRequest({ action: "delete" }), /target account is required/);
    assert.throws(() => parseRequest({ action: "delete", uid: "   " }), /not valid/);
    assert.throws(() => parseRequest({ action: "delete", uid: "a b" }), /not valid/);
    assert.deepEqual(parseRequest({ action: "delete", uid: " uid123 " }), { action: "delete", uid: "uid123" });
});

test("parseRequest normalises email addresses", () => {
    assert.deepEqual(parseRequest({ action: "updateEmail", uid: "abc", email: "  Teacher@School.EDU " }), {
        action: "updateEmail",
        uid: "abc",
        email: "teacher@school.edu"
    });
    assert.throws(() => parseRequest({ action: "updateEmail", uid: "abc", email: "not-an-email" }), /not valid/);
});

test("setDisabled requires a real boolean", () => {
    assert.throws(() => parseRequest({ action: "setDisabled", uid: "abc", disabled: "true" }), /must be true or false/);
    assert.deepEqual(parseRequest({ action: "setDisabled", uid: "abc", disabled: true }), {
        action: "setDisabled",
        uid: "abc",
        disabled: true
    });
});

test("list clamps the page size and trims the search text", () => {
    assert.deepEqual(parseRequest({ action: "list" }), {
        action: "list",
        limit: policy.LIST_LIMIT_DEFAULT,
        query: ""
    });
    assert.equal(parseRequest({ action: "list", limit: 99999 }).limit, policy.LIST_LIMIT_MAX);
    assert.equal(parseRequest({ action: "list", limit: -5 }).limit, policy.LIST_LIMIT_DEFAULT);
    assert.equal(parseRequest({ action: "list", query: "  Cikgu  " }).query, "Cikgu");
});

test("assertNotSelf blocks acting on your own account", () => {
    assert.throws(() => assertNotSelf("me", "me"), /cannot disable or delete/);
    assert.doesNotThrow(() => assertNotSelf("me", "someone-else"));
});

test("assertKeepsAnAdmin protects the last administrator", () => {
    assert.throws(
        () => assertKeepsAnAdmin({ adminCount: 1, targetIsAdmin: true, verb: "deleting" }),
        (error) => error instanceof PolicyError && error.code === "failed-precondition"
    );
    assert.doesNotThrow(() => assertKeepsAnAdmin({ adminCount: 2, targetIsAdmin: true, verb: "deleting" }));
    assert.doesNotThrow(() => assertKeepsAnAdmin({ adminCount: 1, targetIsAdmin: false, verb: "deleting" }));
});

test("safeContinueUrl only accepts the project's own origins", () => {
    assert.equal(safeContinueUrl("https://chronicles-of-malaya.web.app/some/path"), "https://chronicles-of-malaya.web.app/");
    assert.equal(safeContinueUrl("https://evil.example/phish"), DEFAULT_CONTINUE_URL);
    assert.equal(safeContinueUrl("javascript:alert(1)"), DEFAULT_CONTINUE_URL);
    assert.equal(safeContinueUrl(""), DEFAULT_CONTINUE_URL);
    assert.equal(safeContinueUrl(undefined), DEFAULT_CONTINUE_URL);
});
