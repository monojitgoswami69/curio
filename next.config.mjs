import path from 'path';
import { fileURLToPath } from 'url';
import { JSON_BODY_BYTES } from './src/lib/uploadLimits.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // Match Python's 512 MiB upload limit, including base64 expansion and JSON overhead.
    proxyClientMaxBodySize: JSON_BODY_BYTES,
    // Allow provider generation plus the configured fallback window to stream.
    proxyTimeout: 130_000,
  },
  // Keep the existing same-origin browser API contract while routing AI and
  // ingestion workloads to the unified Python backend when configured.
  async rewrites() {
    const backend = (process.env.CURIO_BACKEND_URL || '').replace(/\/+$/, '');
    if (!backend) return [];

    const paths = [
      '/api/v1/query/stream',
      '/api/v1/search',
      '/api/v1/sessions',
      '/api/v1/sessions/:path*',
      '/api/v1/feedback',
      '/api/v1/ingest',
      '/api/v1/admin/jobs',
      '/api/v1/admin/jobs/:path*',
      '/api/v1/documents/:documentId',
      '/api/v1/documents/:documentId/reindex',
      '/api/v1/documents/:documentId/chapters',
      '/api/v1/documents/:documentId/status',
      '/api/v1/documents/:documentId/progress/stream',
      '/api/v1/documents/:documentId/content',
      '/api/v1/documents/:documentId/concepts',
      '/api/v1/documents/:documentId/chunks/:chunkId',
      '/api/v1/documents/:documentId/chunks/:chunkId/context',
      '/api/v1/quiz/generate',
      '/api/v1/assignments/generate',
      '/api/v1/flashcards/generate',
      '/api/v1/flashcards/from-selection',
    ];

    return {
      beforeFiles: paths.map((source) => ({
        source,
        destination: `${backend}${source}`,
      })),
    };
  },
  serverExternalPackages: ['pg', '@neondatabase/serverless', '@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner'],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'api.dicebear.com',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
    ],
  },
  turbopack: {
    resolveAlias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  webpack: (config) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': path.resolve(__dirname, 'src'),
    };
    return config;
  },
};

export default nextConfig;
