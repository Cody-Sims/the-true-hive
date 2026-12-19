// Fail-closed guard for destructive test fixtures (schema create/drop,
// truncate, seed). Messages never include the connection string.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function describeTestDatabaseProblem(value) {
  if (typeof value !== "string" || value.trim() === "")
    return "no TEST_DATABASE_URL is set";
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return "the value is not a parseable postgres URL";
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    return "the value is not a postgres URL";
  const hosts = [url.hostname];
  const socketHost = url.searchParams.get("host");
  if (socketHost) hosts.push(socketHost);
  for (const raw of hosts) {
    let host = raw;
    try {
      host = decodeURIComponent(raw);
    } catch {
      return "the host is not decodable";
    }
    host = host.toLowerCase();
    const isSocket = host.startsWith("/");
    if (host !== "" && !isSocket && !LOCAL_HOSTS.has(host))
      return "the database host is not local (localhost, 127.0.0.1, ::1 or a unix socket)";
  }
  let name = "";
  try {
    name = decodeURIComponent(url.pathname.replace(/^\//, ""));
  } catch {
    return "the database name is not decodable";
  }
  if (!name.toLowerCase().includes("test"))
    return "the database name does not contain 'test'";
  return null;
}

export function assertLocalTestDatabase(value, label = "TEST_DATABASE_URL") {
  const problem = describeTestDatabaseProblem(value);
  if (problem)
    throw new Error(
      `Refusing to run destructive test fixtures: ${problem}. ${label} must point at a disposable local database (host localhost/127.0.0.1/::1/unix socket, name containing 'test'). Hosted, UAT and production databases are never allowed.`,
    );
  return value.trim();
}
