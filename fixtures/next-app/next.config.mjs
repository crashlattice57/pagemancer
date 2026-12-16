export default {
  devIndicators: false,
  agentRules: false,
  experimental: { cpus: 2, agentUpgrade: false },
  allowedDevOrigins: process.env.DEV_ORIGINS?.split(",") ?? [],
  turbopack: { root: import.meta.dirname },
};
