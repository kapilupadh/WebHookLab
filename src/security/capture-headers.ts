// A browser may send our own session cookie to a receiver on the same origin.
// Keep provider headers intact except for WebhookLab's internal credentials.
export function captureHeaders(raw: string[]) {
  const result: string[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index];
    const value = raw[index + 1];
    if (name === undefined || value === undefined) continue;
    const key = name.toLowerCase();
    if (key === "x-csrf-token") continue;
    if (
      key === "cookie" &&
      /(?:^|;)\s*(?:__Host-webhooklab|webhooklab_session)=/.test(value)
    ) {
      const remaining = value
        .split(";")
        .filter(
          (part) => !/^\s*(?:__Host-webhooklab|webhooklab_session)=/.test(part),
        );
      if (remaining.length) result.push(name, remaining.join(";").trim());
    } else {
      result.push(name, value);
    }
  }
  return result;
}
