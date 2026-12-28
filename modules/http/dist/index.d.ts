import Fastify from 'fastify';
import { Core, Monitor } from '../../core/dist/index.js';
export declare function gateway(bindings: Map<string, Core>, control?: {
    timing?: boolean;
    key: string;
    monitor: Monitor;
    manage?: (input: unknown) => Promise<unknown>;
}): Fastify.FastifyInstance<import("node:http").Server<typeof import("node:http").IncomingMessage, typeof import("node:http").ServerResponse>, import("node:http").IncomingMessage, import("node:http").ServerResponse<import("node:http").IncomingMessage>, Fastify.FastifyBaseLogger, Fastify.FastifyTypeProviderDefault> & PromiseLike<Fastify.FastifyInstance<import("node:http").Server<typeof import("node:http").IncomingMessage, typeof import("node:http").ServerResponse>, import("node:http").IncomingMessage, import("node:http").ServerResponse<import("node:http").IncomingMessage>, Fastify.FastifyBaseLogger, Fastify.FastifyTypeProviderDefault>> & {
    __linterBrands: "SafePromiseLike";
};
export { start, maintenance, config, importBeta, policyBindings } from './runtime.js';
