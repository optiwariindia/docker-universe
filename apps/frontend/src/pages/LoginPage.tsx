import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ExternalLink, Lock, Orbit, ShieldCheck } from 'lucide-react';
import type { AuthPublicConfig } from '@docker-universe/shared';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/contexts/AuthContext';
import { API_BASE, ApiError, apiRequest } from '@/lib/api';

export function LoginPage(): React.ReactElement {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string | null>(searchParams.get('error'));
  const [submitting, setSubmitting] = React.useState(false);
  const [authConfig, setAuthConfig] = React.useState<AuthPublicConfig>({
    disableLocalLogin: false,
    oidcProviders: [],
  });

  React.useEffect(() => {
    let mounted = true;
    apiRequest<AuthPublicConfig>('/auth/config')
      .then((cfg) => {
        if (mounted && Array.isArray(cfg?.oidcProviders)) {
          setAuthConfig({
            disableLocalLogin: Boolean(cfg.disableLocalLogin) && cfg.oidcProviders.length > 0,
            oidcProviders: cfg.oidcProviders,
          });
        }
      })
      .catch(() => {
        // Fallback to local login only if config endpoint cannot be reached
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to sign in. Check credentials and backend status.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const oidcProviders = authConfig.oidcProviders;
  const hasOidc = oidcProviders.length > 0;
  const disableLocalLogin = hasOidc && authConfig.disableLocalLogin;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#050914] px-4">
      <div className="glass-card w-full max-w-md p-8 shadow-glow">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-blue-600 text-slate-950 shadow-glow">
            <Orbit className="h-8 w-8" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">
            Docker <span className="text-sky-400">Universe</span>
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            3D Docker Infrastructure Monitoring &amp; Control
          </p>
        </div>

        <div className="mt-7 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-300">
              {error}
            </div>
          )}

          {hasOidc && (
            <div className="space-y-2.5">
              {oidcProviders.map((provider) => (
                <Button
                  key={provider.slug}
                  type="button"
                  variant="default"
                  size="lg"
                  className="w-full"
                  onClick={() => {
                    window.location.assign(
                      `${API_BASE}/auth/oidc/${encodeURIComponent(provider.slug)}/login`,
                    );
                  }}
                >
                  <ExternalLink className="h-4 w-4" />
                  Sign in with {provider.name}
                </Button>
              ))}
            </div>
          )}

          {hasOidc && !disableLocalLogin && (
            <div className="flex items-center gap-3 py-1 text-xs text-slate-500">
              <div className="h-px flex-1 bg-slate-800" />
              <span>or continue with local account</span>
              <div className="h-px flex-1 bg-slate-800" />
            </div>
          )}

          {!disableLocalLogin && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="username" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Username
                </label>
                <Input
                  id="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  autoComplete="username"
                  required
                />
              </div>

              <div>
                <label htmlFor="password" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Password
                </label>
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  autoComplete="current-password"
                  required
                />
              </div>

              <Button
                type="submit"
                variant={hasOidc ? 'secondary' : 'default'}
                className="w-full"
                size="lg"
                disabled={submitting}
              >
                <Lock className="h-4 w-4" />
                {submitting ? 'Authenticating...' : 'Sign In'}
              </Button>
            </form>
          )}
        </div>

        <div className="mt-6 flex items-center justify-center gap-2 border-t border-slate-800 pt-4 text-xs text-slate-500">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <span>
            {hasOidc
              ? `SSO (${oidcProviders.map((p) => p.name).join(', ')}) • HttpOnly JWT & CSRF`
              : 'Protected by HttpOnly JWT cookies & CSRF verification'}
          </span>
        </div>
      </div>
    </div>
  );
}
