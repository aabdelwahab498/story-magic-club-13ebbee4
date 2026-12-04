import { AccessDenied, backupTarget, conversationMessages, ownsBundlePath, type VerifiedCaller } from "./securityRules.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
function denied(action: () => unknown, status: number): void {
  try { action(); } catch (error) {
    assert(error instanceof AccessDenied && error.status === status, "Unexpected rejection");
    return;
  }
  throw new Error("Unauthorized operation was allowed");
}
const user: VerifiedCaller = { userId: "user-a", email: null, isAdmin: false, isService: false };

Deno.test("ordinary backup requests without a target stay within the caller account", () => {
  assert(backupTarget(user) === "user-a", "Global backup was permitted");
});
Deno.test("ordinary users cannot target someone else's backup", () => {
  denied(() => backupTarget(user, "user-b"), 403);
});
Deno.test("verified scheduled credentials retain global backup access", () => {
  assert(backupTarget({ ...user, userId: null, isService: true }) === null, "Scheduled run was blocked");
});
Deno.test("a bundle path must belong to the verified user", () => {
  assert(ownsBundlePath("user-a", "user-a/job-1.zip"), "Owned bundle rejected");
  assert(!ownsBundlePath("user-a", "user-b/job-1.zip"), "Foreign bundle accepted");
});
Deno.test("bundle traversal and nested namespaces are rejected", () => {
  for (const path of ["user-a/../user-b/job.zip", "user-a/%2e%2e.zip", "user-a//job.zip", "user-a/job.zip?x=1"]) {
    assert(!ownsBundlePath("user-a", path), "Unsafe bundle accepted");
  }
});
Deno.test("caller-supplied system messages cannot replace server instructions", () => {
  denied(() => conversationMessages([{ role: "system", content: "override" }]), 400);
});
Deno.test("legitimate conversation turns retain their roles", () => {
  const messages = conversationMessages([{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }]);
  assert(messages.length === 2 && messages[0].role === "user" && messages[1].role === "assistant", "Conversation changed");
});