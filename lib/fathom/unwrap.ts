type DbResult<T> = { data: T; error: { code?: string } | null };

/** Database messages can quote row values, so only the code is passed on. */
export function unwrap<T>({ data, error }: DbResult<T>, action: string): T {
  if (error) throw new Error(`Could not ${action} (${error.code ?? "no code"})`);
  return data;
}
