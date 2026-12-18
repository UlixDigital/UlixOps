// FTP / FTPS transport for the Files tab (A185). Same SftpSession surface as ssh2 SFTP so
// runSiteFiles stays shared. basic-ftp handles plain FTP and explicit FTPS.
import { hasDotDotSegment } from "./path-safety";
import type { SshTarget } from "@ulixops/shared";
import { Client, type FileInfo } from "basic-ftp";
import { Readable, Writable } from "node:stream";
import type { SftpDirEntry, SftpFile, SftpSession, SshSession } from "./ssh";

const MAX_SFTP_FILE_BYTES = 5 * 1024 * 1024;
const MAX_SFTP_FILES = 5_000;
const MAX_SFTP_TOTAL_BYTES = 50 * 1024 * 1024;

export async function connectFtp(target: SshTarget, secret: string): Promise<SshSession> {
  const client = new Client(20_000);
  client.ftp.verbose = false;
  const secure = target.protocol === "ftps";
  const user = target.authMode === "anonymous" ? "anonymous" : target.user;
  const password =
    target.authMode === "anonymous" ? "anonymous@" : target.authMode === "password" ? secret : "";
  if (target.authMode === "key") {
    throw new Error("Key file logon is only available for SFTP, not FTP/FTPS.");
  }
  try {
    await client.access({
      host: target.host,
      port: target.port,
      user,
      password,
      secure: secure ? true : false,
      secureOptions: secure ? { rejectUnauthorized: true } : undefined,
    });
  } catch (error) {
    client.close();
    throw error instanceof Error ? error : new Error(String(error));
  }
  return new FtpSession(client);
}

class FtpSession implements SshSession {
  readonly hostKey = "";
  private cached: Promise<SftpSession> | null = null;

  constructor(private readonly client: Client) {}

  exec(): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return Promise.reject(new Error("Shell commands are not available over FTP/FTPS."));
  }

  sftp(): Promise<SftpSession> {
    if (!this.cached) this.cached = Promise.resolve(new FtpFs(this.client));
    return this.cached;
  }

  close(): void {
    this.cached = null;
    try {
      this.client.close();
    } catch {
      // already closed
    }
  }
}

class FtpFs implements SftpSession {
  constructor(private readonly client: Client) {}

  async stat(remotePath: string): Promise<{ isDirectory: boolean; size: number } | null> {
    try {
      const size = await this.client.size(remotePath);
      return { isDirectory: false, size };
    } catch {
      try {
        const cwd = await this.client.pwd();
        await this.client.cd(remotePath);
        await this.client.cd(cwd);
        return { isDirectory: true, size: 0 };
      } catch {
        return null;
      }
    }
  }

  async readFile(remotePath: string, maxBytes = MAX_SFTP_FILE_BYTES): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    const writable = new Writable({
      write(chunk, _enc, cb) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxBytes) {
          cb(new Error(`Remote file exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(buf);
        cb();
      },
    });
    await this.client.downloadTo(writable, remotePath);
    return Buffer.concat(chunks);
  }

  readFileHead(remotePath: string, maxBytes?: number): Promise<Buffer> {
    return this.readFile(remotePath, maxBytes);
  }

  readFileTail(remotePath: string, maxBytes?: number): Promise<Buffer> {
    return this.readFile(remotePath, maxBytes);
  }

  async writeFile(remotePath: string, data: Buffer): Promise<void> {
    await this.client.uploadFrom(Readable.from(data), remotePath);
  }

  async mkdirp(remotePath: string): Promise<void> {
    await this.client.ensureDir(remotePath);
  }

  async listDir(remotePath: string): Promise<SftpDirEntry[]> {
    const list = await this.client.list(remotePath);
    return list.filter((e) => e.name !== "." && e.name !== "..").map((e) => toEntry(e));
  }

  async readTree(remoteDir: string): Promise<SftpFile[]> {
    const files: SftpFile[] = [];
    let totalBytes = 0;
    const walk = async (dir: string, prefix: string) => {
      const entries = await this.listDir(dir);
      for (const entry of entries) {
        const full = `${dir.replace(/\/$/, "")}/${entry.name}`;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory) {
          await walk(full, rel);
          continue;
        }
        if (!entry.isFile) continue;
        if (files.length >= MAX_SFTP_FILES) throw new Error("Too many files in plugin folder");
        const data = await this.readFile(full);
        totalBytes += data.length;
        if (totalBytes > MAX_SFTP_TOTAL_BYTES) throw new Error("Plugin folder exceeds size limit");
        files.push({ path: rel, data });
      }
    };
    await walk(remoteDir, "");
    return files;
  }

  async writeTree(remoteDir: string, files: readonly SftpFile[]): Promise<void> {
    await this.mkdirp(remoteDir);
    for (const file of files) {
      if (!file.path || hasDotDotSegment(file.path) || file.path.startsWith("/")) {
        throw new Error(`Refused upload path: ${file.path}`);
      }
      const full = `${remoteDir.replace(/\/$/, "")}/${file.path}`;
      const parent = full.slice(0, full.lastIndexOf("/"));
      if (parent.length > remoteDir.length) await this.mkdirp(parent);
      await this.writeFile(full, file.data);
    }
  }

  async rename(from: string, to: string): Promise<void> {
    await this.client.rename(from, to);
  }

  async unlink(remotePath: string): Promise<void> {
    try {
      await this.client.remove(remotePath);
    } catch {
      // Only an empty directory: removeDir would delete the whole tree (A225).
      await this.client.removeEmptyDir(remotePath);
    }
  }

  async rmTree(remotePath: string): Promise<void> {
    await this.client.removeDir(remotePath);
  }

  close(): void {
    // Parent FtpSession owns the Client.
  }
}

function toEntry(e: FileInfo): SftpDirEntry {
  const isDirectory = e.isDirectory;
  const isFile = e.isFile;
  return {
    name: e.name,
    isDirectory,
    isFile,
    size: e.size,
    mtime: e.modifiedAt ? Math.floor(e.modifiedAt.getTime() / 1000) : null,
  };
}
