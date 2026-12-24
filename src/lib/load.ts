import { decodeFile } from './musicxml';

export async function loadUrl(input: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(input.trim(), location.href);
  } catch {
    throw new Error('That isn’t a complete web address. It should start with https://');
  }
  // GitHub's file pages are HTML; the raw file lives on another host.
  const gh = /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
  if (url.hostname === 'github.com' && gh) url = new URL(`https://raw.githubusercontent.com/${gh[1]}/${gh[2]}`);

  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(
      `${url.hostname} can’t be reached, or doesn’t let other sites read its files. Download the score, then open the file here.`,
    );
  }
  if (!response.ok) throw new Error(`${url.hostname} answered with an error (${response.status}). Check the address.`);
  return decodeFile(new Uint8Array(await response.arrayBuffer()));
}

export const loadFile = async (file: File) => decodeFile(new Uint8Array(await file.arrayBuffer()));
