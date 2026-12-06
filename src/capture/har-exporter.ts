import { redactHeaders } from '../security/ssrf.js';
import type { NetworkObservation } from '../types/capture.js';

export interface HarLog {
  log: {
    version: '1.2';
    creator: { name: string; version: string };
    entries: Array<{
      startedDateTime: string;
      time: number;
      request: {
        method: string;
        url: string;
        httpVersion: string;
        headers: Array<{ name: string; value: string }>;
        queryString: Array<{ name: string; value: string }>;
        headersSize: number;
        bodySize: number;
      };
      response: {
        status: number;
        statusText: string;
        httpVersion: string;
        headers: Array<{ name: string; value: string }>;
        content: {
          size: number;
          mimeType: string;
          text?: string;
        };
        headersSize: number;
        bodySize: number;
      };
    }>;
  };
}

export function buildHar12(observations: NetworkObservation[]): HarLog {
  return {
    log: {
      version: '1.2',
      creator: { name: 'WebRebuilder', version: '0.1.0' },
      entries: observations.map((obs) => {
        const { headers: cleanReqHeaders } = redactHeaders(obs.requestHeaders);
        const { headers: cleanResHeaders } = redactHeaders(obs.responseHeaders);
        let queryString: Array<{ name: string; value: string }> = [];
        try {
          const u = new URL(obs.url);
          queryString = [...u.searchParams.entries()].map(([name, value]) => ({ name, value }));
        } catch {
          queryString = [];
        }

        const bodyText = obs.responseBodySample;
        const bodySize = obs.responseBodySizeBytes ?? (bodyText ? Buffer.byteLength(bodyText) : 0);

        return {
          startedDateTime: obs.timestamp,
          time: 0,
          request: {
            method: obs.method,
            url: obs.url,
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(cleanReqHeaders).map(([name, value]) => ({ name, value })),
            queryString,
            headersSize: -1,
            bodySize: -1
          },
          response: {
            status: obs.statusCode,
            statusText: '',
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(cleanResHeaders).map(([name, value]) => ({ name, value })),
            content: {
              size: bodySize,
              mimeType: obs.mimeType,
              ...(bodyText !== undefined ? { text: bodyText } : {})
            },
            headersSize: -1,
            bodySize
          }
        };
      })
    }
  };
}
