import type { Store } from "./model";

async function request<T>(
  route: string,
  body?: unknown,
  method = body ? "POST" : "GET",
): Promise<T> {
  const response = await fetch(`./api/${route}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

export const store: Store = {
  board: (day) => request(`board?day=${encodeURIComponent(day)}`),
  options: (body) => request("options", body),
  write: (op, id, body) => {
    if (op === "create") return request("slots", body);
    if (op === "edit") return request(`slots/${id}`, body, "PUT");
    return request(`slots/${id}/${op}`, body);
  },
};
