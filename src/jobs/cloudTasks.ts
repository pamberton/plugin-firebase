import type { App } from 'firebase-admin/app'
import type { FunctionScope, TaskOptions } from 'firebase-admin/functions'
import type { Field, TaskConfig, TaskHandlerResult } from 'payload'

import { getFunctions } from 'firebase-admin/functions'

import '../lib/firebase-admin.js'

export interface EnqueueFirebaseTaskConfig {
  /**
   * Optional Firebase Admin App instance.
   */
  app?: App
  /**
   * Optional Firebase Functions scope.
   */
  scope?: FunctionScope
}

export interface CloudTaskPayloadTaskOptions<TInput extends object = Record<string, unknown>> {
  /**
   * Optional Firebase Admin App instance.
   */
  app?: App
  /**
   * Payload field schema for the task input.
   */
  inputSchema?: Field[]
  /**
   * Human-friendly label for the Payload task.
   */
  label?: string
  /**
   * Optional mapper to transform Payload task input into the Cloud Task queue payload.
   */
  mapInput?: (input: TInput) => Record<string, unknown>
  /**
   * Payload field schema for the task output.
   */
  outputSchema?: Field[]
  /**
   * Target Firebase `onTaskDispatched` function / Cloud Tasks queue name.
   */
  queueName: string
  /**
   * Payload task retry configuration.
   */
  retries?: TaskConfig['retries']
  /**
   * Optional Firebase Functions scope.
   */
  scope?: FunctionScope
  /**
   * Unique Payload task slug.
   */
  slug: string
  /**
   * Optional Cloud Tasks enqueue options (static or derived from task input/job).
   */
  taskOptions?: ((args: { input: TInput; job: unknown }) => TaskOptions) | TaskOptions
}

export interface CloudTaskOutput {
  enqueued: boolean
  queueName: string
}

/**
 * Enqueues a task payload onto a Firebase Functions `taskQueue` (`onTaskDispatched` Gen 2 Function).
 */
export async function enqueueFirebaseTask<T = Record<string, unknown>>(
  queueName: string,
  data: T,
  options?: TaskOptions,
  config?: EnqueueFirebaseTaskConfig,
): Promise<void> {
  const queue = getFunctions(config?.app).taskQueue<T>(queueName, config?.scope)
  await queue.enqueue(data, options)
}

/**
 * Creates a Payload `TaskConfig` whose handler dispatches jobs to a Firebase Cloud Tasks queue.
 */
export function createCloudTaskPayloadTask<TInput extends object = Record<string, unknown>>(
  options: CloudTaskPayloadTaskOptions<TInput>,
): TaskConfig<{ input: TInput; output: CloudTaskOutput }> {
  return {
    handler: async ({ input, job }) => {
      const payloadData = options.mapInput
        ? options.mapInput(input)
        : (input as Record<string, unknown>)
      const resolvedTaskOptions =
        typeof options.taskOptions === 'function'
          ? options.taskOptions({ input, job })
          : options.taskOptions

      await enqueueFirebaseTask(options.queueName, payloadData, resolvedTaskOptions, {
        app: options.app,
        scope: options.scope,
      })

      const output: CloudTaskOutput = {
        enqueued: true,
        queueName: options.queueName,
      }

      return {
        output,
      } as TaskHandlerResult<{ input: TInput; output: CloudTaskOutput }>
    },
    ...(options.inputSchema ? { inputSchema: options.inputSchema } : {}),
    ...(options.label ? { label: options.label } : {}),
    ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
    slug: options.slug,
  }
}
