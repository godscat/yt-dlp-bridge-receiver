import type { ConfigStore } from './config'
import type { ReceiverDatabase } from './db'
import type { PairingManager } from './pairing'
import type { DataPaths } from './paths-types'
import { TaskQueue } from './queue'
import { TaskService } from './task-service'

export interface ReceiverContext {
  version: string
  startedAt: number
  configStore: ConfigStore
  db: ReceiverDatabase
  pairing: PairingManager
  queue: TaskQueue
  taskService: TaskService
  paths: DataPaths
}

export function createReceiverContext(input: {
  version: string
  configStore: ConfigStore
  db: ReceiverDatabase
  pairing: PairingManager
  paths: DataPaths
}): ReceiverContext {
  const queue = new TaskQueue({ db: input.db, configStore: input.configStore, paths: input.paths })
  const taskService = new TaskService({
    configStore: input.configStore,
    paths: input.paths,
    db: input.db,
    queue,
  })
  return {
    version: input.version,
    startedAt: Date.now(),
    configStore: input.configStore,
    db: input.db,
    pairing: input.pairing,
    queue,
    taskService,
    paths: input.paths,
  }
}
