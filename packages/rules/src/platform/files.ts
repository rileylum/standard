import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect"

export class FileError extends Schema.TaggedError<FileError>()("FileError", {
  path: Schema.String,
  message: Schema.String
}) {}

const fail = (target: string) => (error: { readonly message: string }) => new FileError({ path: target, message: error.message })

/** The file system as check uses it: whole-file text reads and writes, and recursive listings. */
export class Files extends Context.Service<Files, {
  readonly read: (path: string) => Effect.Effect<string, FileError>
  /** Writes the file, creating its parent directories. */
  readonly write: (path: string, content: string) => Effect.Effect<void, FileError>
  readonly exists: (path: string) => Effect.Effect<boolean, FileError>
  /** Every file under dir, recursively, as sorted '/'-separated paths relative to dir. */
  readonly list: (dir: string) => Effect.Effect<ReadonlyArray<string>, FileError>
}>()("@standard/rules/platform/Files") {
  static readonly layer = Layer.effect(
    Files,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const read = (target: string) => fs.readFileString(target).pipe(Effect.mapError(fail(target)))
      const write = (target: string, content: string) =>
        fs.makeDirectory(path.dirname(target), { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(target, content)),
          Effect.mapError(fail(target))
        )
      const exists = (target: string) => fs.exists(target).pipe(Effect.mapError(fail(target)))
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

      return Files.of({ read, write, exists, list })
    })
  )
}
