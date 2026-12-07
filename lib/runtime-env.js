// Only deployed Production handlers can receive service credentials. Keep local
// presentation and access rules available without inheriting a provider key.
export function httpEnvironment(req, env = process.env) {
  if (!req.localDevServer && env.VERCEL === '1' && env.VERCEL_ENV === 'production') return env;
  return {
    ADMIN_API_KEY: env.ADMIN_API_KEY,
    DATA_RIGHTS_REVIEWED: env.DATA_RIGHTS_REVIEWED,
    PUBLIC_SAVED_LISTINGS: env.PUBLIC_SAVED_LISTINGS,
    PUBLIC_SAVED_LISTINGS_PRODUCTION_HOST: env.PUBLIC_SAVED_LISTINGS_PRODUCTION_HOST,
    NODE_ENV: env.NODE_ENV,
    VERCEL: env.VERCEL,
    VERCEL_ENV: req.localDevServer ? 'development' : env.VERCEL_ENV,
    VERCEL_PROJECT_PRODUCTION_URL: env.VERCEL_PROJECT_PRODUCTION_URL,
    AI_PROVIDER: 'local',
    ENABLE_WALKING_ROUTES: 'false',
    ENABLE_TMAP_DIAGNOSTICS: 'false'
  };
}
