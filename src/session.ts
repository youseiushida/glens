import { join } from "@std/path";

export function homeDir(): string {
  return Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
}

export function glensDir(): string {
  return join(homeDir(), ".glens");
}

export function defaultProfileDir(): string {
  return join(glensDir(), "profile");
}

export function jarPath(): string {
  return join(glensDir(), "cookies.json");
}

export interface CookieEntry {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
}

export async function saveJar(
  cookies: CookieEntry[],
  userAgent: string,
): Promise<void> {
  await Deno.mkdir(glensDir(), { recursive: true });
  await Deno.writeTextFile(
    jarPath(),
    JSON.stringify({ userAgent, savedAt: Date.now(), cookies }, null, 2),
  );
}

export async function loadJar(): Promise<
  { userAgent: string; cookies: CookieEntry[] } | null
> {
  try {
    const j = JSON.parse(await Deno.readTextFile(jarPath()));
    if (!Array.isArray(j.cookies)) return null;
    return j;
  } catch {
    return null;
  }
}
