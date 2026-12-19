import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppState, Settings } from "../shared/types.ts";
import { DEFAULT_SETTINGS } from "./constants.ts";

export function createDefaultState(): AppState {
  return {
    version: 1,
    tracks: [],
    playlists: [],
    schedules: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

function parseState(input: string): AppState {
  const value: unknown = JSON.parse(input);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid state file: expected an object");
  }

  const state = value as Record<string, unknown>;
  if (
    state.version !== 1 ||
    !Array.isArray(state.tracks) ||
    !Array.isArray(state.playlists) ||
    !Array.isArray(state.schedules) ||
    typeof state.settings !== "object" ||
    state.settings === null ||
    Array.isArray(state.settings)
  ) {
    throw new Error("Invalid or unsupported state file");
  }

  return {
    version: 1,
    tracks: state.tracks as AppState["tracks"],
    playlists: state.playlists as AppState["playlists"],
    schedules: state.schedules as AppState["schedules"],
    settings: {
      ...DEFAULT_SETTINGS,
      ...(state.settings as Partial<Settings>),
    },
  };
}

export class StateStore {
  readonly statePath: string;
  private state: AppState;
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    readonly dataDir: string,
    state: AppState,
    private readonly sessionOnly = false,
  ) {
    this.statePath = join(dataDir, "state.json");
    this.state = sessionOnly
      ? {
          ...state,
          tracks: [],
          playlists: [],
          schedules: [],
          settings: { ...state.settings, activePlaylistId: "all" },
        }
      : state;
  }

  static async open(dataDir: string, sessionOnly = false): Promise<StateStore> {
    await mkdir(dataDir, { recursive: true });
    const statePath = join(dataDir, "state.json");
    let state: AppState;
    try {
      state = parseState(await readFile(statePath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        state = createDefaultState();
      } else if (error instanceof SyntaxError) {
        throw new Error(`Unable to parse ${statePath}: ${error.message}`);
      } else {
        throw error;
      }
    }
    const store = new StateStore(dataDir, state, sessionOnly);
    if (sessionOnly) await store.persist(store.state);
    return store;
  }

  snapshot(): AppState {
    return structuredClone(this.state);
  }

  update<T>(
    mutation: (state: AppState) => T | Promise<T>,
  ): Promise<T> {
    const operation = this.queue.then(async () => {
      const draft = structuredClone(this.state);
      const result = await mutation(draft);
      await this.persist(draft);
      this.state = draft;
      return result;
    });

    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async persist(state: AppState): Promise<void> {
    const persistedState = this.sessionOnly
      ? {
          ...state,
          tracks: [],
          playlists: [],
          schedules: [],
          settings: { ...state.settings, activePlaylistId: "all" },
        }
      : state;
    const temporaryPath = join(this.dataDir, `.state-${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, `${JSON.stringify(persistedState, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.statePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}
