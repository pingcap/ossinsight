import {Octokit} from "octokit";
import pino from "pino";

export const SYMBOL_TOKEN = Symbol('GITHUB_ACCESS_TOKEN');

export function eraseToken (value: string | undefined): string {
    return value ? 'authenticated' : 'anonymous';
}

export function createOctokitClient(parentLogger: pino.Logger, token: string | undefined): Octokit {
    if (!token) {
        parentLogger.warn('No GitHub personal token provided, using anonymous GitHub client.');
    }

    const erasedToken = eraseToken(token);
    const log = parentLogger.child({ octokit: erasedToken });

    const octokit = new Octokit({
        auth: token,
        log: {
            debug: () => log.debug('GitHub client debug event.'),
            info: () => log.info('GitHub client event.'),
            warn: () => log.warn('GitHub client warning.'),
            error: () => log.error('GitHub client error.'),
        },
        throttle: {
            onRateLimit: (retryAfter: number, options: any, octokit: Octokit) => {
                log.warn('GitHub request quota exhausted.');

                if (options.request.retryCount <= 1) {
                    // only retries once
                    log.info({retryAfter}, 'Retrying GitHub request.');
                    return true;
                }
            },
            onSecondaryRateLimit: (retryAfter: number, options: any, octokit: Octokit) => {
                log.warn('GitHub secondary rate limit reached.');

                if (options.request.retryCount <= 1) {
                    // only retries once
                    log.info({retryAfter}, 'Retrying GitHub request.');
                    return true;
                }
            },
        }
    });

    Object.defineProperty(octokit, SYMBOL_TOKEN, {
        value: token,
        writable: false,
        enumerable: false,
        configurable: false
    });

    return octokit;
}

export function getOctokitToken(octokit: Octokit): string {
    const { value: token } = Object.getOwnPropertyDescriptor(octokit, SYMBOL_TOKEN)!;
    return token;
}
