import { createHash } from "node:crypto"
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect"
import type { Scope } from "effect"

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
  path: Schema.String,
  message: Schema.String
}) {}

const fail = (target: string) => (error: { readonly message: string }) => new FileError({ path: target, message: error.message })

/** The file system as check uses it: whole-file text reads and writes, and recursive listings. */
export class Files extends Context.Service<Files, {
  readonly read: (path: string) => Effect.Effect<string, FileError>
  /** Writes the file, creating its parent directories; refuses (FileError) when the file or its folder is a symbolic link. */
  readonly write: (path: string, content: string) => Effect.Effect<void, FileError>
  readonly exists: (path: string) => Effect.Effect<boolean, FileError>
  /** Whether the path names a regular file, following symbolic links: false for a folder, or when nothing is there. */
  readonly isFile: (path: string) => Effect.Effect<boolean, FileError>
  /** Every file under dir, recursively, as sorted '/'-separated paths relative to dir. */
  readonly list: (dir: string) => Effect.Effect<ReadonlyArray<string>, FileError>
  /** The path with every symbolic link resolved. */
  readonly realPath: (path: string) => Effect.Effect<string, FileError>
  /** Moves the file to `to`, replacing any file there: a write to a temporary file plus a rename is atomic. */
  readonly rename: (from: string, to: string) => Effect.Effect<void, FileError>
  /**
   * The sha256 of the file's bytes, as hex. A symbolic link hashes the text of its target, without following it,
   * and a folder (git lists a submodule as one entry) hashes as "dir".
   */
  readonly hash: (path: string) => Effect.Effect<string, FileError>
  /** A new empty folder outside the project, removed when the scope closes: for files a tool insists on writing. */
  readonly tempDirectory: Effect.Effect<string, FileError, Scope.Scope>
}>()("@standard/rules/platform/Files") {
  static readonly layer = Layer.effect(
    Files,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const read = (target: string) => fs.readFileString(target).pipe(Effect.mapError(fail(target)))
      const isLink = (target: string) =>
        fs.lstat(target).pipe(
          Effect.map((info) => info.type === "SymbolicLink"),
          // Absent (or unreadable) is not a link; the write itself reports any real problem.
          Effect.catch(() => Effect.succeed(false))
        )
      // check writes only files it generates; through a link it would overwrite whatever the link points at.
      const refuseLinks = (target: string) =>
        Effect.forEach([path.dirname(target), target], (candidate) =>
          isLink(candidate).pipe(
            Effect.flatMap((link) =>
              link
                ? Effect.fail(
                  new FileError({
                    path: target,
                    message: `refusing to write through the symbolic link ${candidate}. check generates this file; ` +
                      "delete the link (and keep generated files out of git), then run check again."
                  })
                )
                : Effect.void
            )
          ), { discard: true })
      const write = (target: string, content: string) =>
        refuseLinks(target).pipe(
          Effect.andThen(
            fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(
              Effect.andThen(fs.writeFileString(target, content)),
              Effect.mapError(fail(target))
            )
          )
        )
      const exists = (target: string) => fs.exists(target).pipe(Effect.mapError(fail(target)))
      const isFile = (target: string) =>
        fs.exists(target).pipe(
          Effect.flatMap((present) => present ? fs.stat(target).pipe(Effect.map((info) => info.type === "File")) : Effect.succeed(false)),
          Effect.mapError(fail(target))
        )
      const list = (dir: string) =>
        Effect.gen(function*() {
          const names = yield* fs.readDirectory(dir, { recursive: true })
          const files: Array<string> = []
          for (const name of names) {
            const info = yield* fs.stat(path.join(dir, name))
            if (info.type === "File") {
              files.push(name.split(path.sep).join("/"))
            }
          }
          return files.sort()
        }).pipe(Effect.mapError(fail(dir)))

      const realPath = (target: string) => fs.realPath(target).pipe(Effect.mapError(fail(target)))
      const rename = (from: string, to: string) => fs.rename(from, to).pipe(Effect.mapError(fail(from)))
      const hash = (target: string) =>
        fs.lstat(target).pipe(
          Effect.flatMap((info) => {
            if (info.type === "Directory") {
              return Effect.succeed("dir")
            }
            const bytes = info.type === "SymbolicLink"
              ? fs.readLink(target).pipe(Effect.map((text) => new TextEncoder().encode(text)))
              : fs.readFile(target)
            return bytes.pipe(Effect.map((data) => createHash("sha256").update(data).digest("hex")))
          }),
          Effect.mapError(fail(target))
        )
      const tempDirectory = fs.makeTempDirectoryScoped({ prefix: "standard-check-" }).pipe(Effect.mapError(fail("temp directory")))

      return Files.of({ read, write, exists, isFile, list, realPath, rename, hash, tempDirectory })
    })
  )
}
