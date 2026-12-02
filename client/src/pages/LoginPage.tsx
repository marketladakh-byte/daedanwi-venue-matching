import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, Mail, Sparkles, UserPlus } from 'lucide-react';
import { ApiClientError } from '../api/client';
import { useAuth } from '../context/AuthContext';

const DEMO_USERS = [
  {
    key: 'planner1',
    testId: 'demo-login-planner1',
    label: '공연 기획자 1 (서울문화기획)',
    email: 'planner1@demo.kr',
    role: 'PLANNER',
    redirect: '/',
  },
  {
    key: 'planner2',
    testId: 'demo-login-planner2',
    label: '공연 기획자 2 (전국투어프로덕션)',
    email: 'planner2@demo.kr',
    role: 'PLANNER',
    redirect: '/',
  },
  {
    key: 'partner1',
    testId: 'demo-login-partner1',
    label: '공연장 운영자 1 (충청/수도권)',
    email: 'partner1@demo.kr',
    role: 'PARTNER',
    redirect: '/partner',
  },
  {
    key: 'partner2',
    testId: 'demo-login-partner2',
    label: '공연장 운영자 2 (호남/영남/강원·제주)',
    email: 'partner2@demo.kr',
    role: 'PARTNER',
    redirect: '/partner',
  },
  {
    key: 'admin',
    testId: 'demo-login-admin',
    label: '시스템 관리자 (Admin)',
    email: 'admin@demo.kr',
    role: 'ADMIN',
    redirect: '/admin',
  },
] as const;

export function LoginPage() {
  const { login, register } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'PLANNER' | 'PARTNER'>('PLANNER');
  const [organization, setOrganization] = useState('');
  const [phone, setPhone] = useState('');
  const [businessRegNo, setBusinessRegNo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const u = await login(email, password);
      if (u.role === 'ADMIN') navigate('/admin');
      else if (u.role === 'PARTNER') navigate('/partner');
      else navigate('/');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '로그인에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const u = await register({
        email,
        password,
        name,
        role,
        organization,
        phone: phone || undefined,
        businessRegNo: businessRegNo || undefined,
      });
      if (u.role === 'PARTNER') navigate('/partner');
      else navigate('/');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '회원가입에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async (demo: (typeof DEMO_USERS)[number]) => {
    setError(null);
    setSubmitting(true);
    try {
      await login(demo.email, 'Demo1234!');
      navigate(demo.redirect);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '데모 로그인에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-6 py-4">
      <div className="md:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex gap-2 border-b border-slate-200 pb-4 mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 rounded-lg py-2 text-sm font-semibold ${
              mode === 'login' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            로그인
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
            }}
            className={`flex-1 rounded-lg py-2 text-sm font-semibold inline-flex items-center justify-center gap-1.5 ${
              mode === 'register' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            <UserPlus className="h-4 w-4" />
            회원가입
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        )}

        {mode === 'login' ? (
          <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">이메일</label>
              <div className="relative">
                <Mail className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="email"
                  required
                  data-testid="login-email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="planner1@demo.kr"
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">비밀번호</label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="password"
                  required
                  data-testid="login-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              data-testid="login-submit"
              className="w-full rounded-lg bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? '로그인 중...' : '로그인'}
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void handleRegisterSubmit(e)} className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRole('PLANNER')}
                className={`rounded-lg border py-2 text-xs font-semibold ${
                  role === 'PLANNER'
                    ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                공연 기획자 (PLANNER)
              </button>
              <button
                type="button"
                onClick={() => setRole('PARTNER')}
                className={`rounded-lg border py-2 text-xs font-semibold ${
                  role === 'PARTNER'
                    ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 text-slate-600'
                }`}
              >
                공연장 운영자 (PARTNER)
              </button>
            </div>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="이메일"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호 (8자 이상)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="성명"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              placeholder="소속 기관/단체명"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="연락처 (010-0000-0000)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                value={businessRegNo}
                onChange={(e) => setBusinessRegNo(e.target.value)}
                placeholder="사업자등록번호 (선택)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? '가입 중...' : '회원가입 완료'}
            </button>
          </form>
        )}
      </div>

      <div className="md:col-span-5 rounded-2xl border border-slate-200 bg-slate-900 p-6 text-white shadow-sm flex flex-col justify-between">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-semibold text-indigo-300 mb-3">
            <Sparkles className="h-3.5 w-3.5" />
            3-Role 원클릭 데모 계정
          </div>
          <h2 className="text-lg font-bold mb-1">빠른 역할 전환 로그인</h2>
          <p className="text-xs text-slate-300 mb-4">
            비밀번호 입력 없이 공연 기획자, 공연장 운영자, 시스템 관리자 계정을 즉시 체험할 수 있습니다.
          </p>
          <div className="space-y-2">
            {DEMO_USERS.map((demo) => (
              <button
                key={demo.key}
                type="button"
                disabled={submitting}
                data-testid={demo.testId}
                onClick={() => void handleDemoLogin(demo)}
                className="w-full text-left rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2.5 hover:bg-slate-700 transition-colors"
              >
                <div className="text-xs font-bold text-white">{demo.label}</div>
                <div className="text-[11px] text-slate-400">{demo.email}</div>
              </button>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-slate-400 mt-4">
          모든 데모 계정 공통 비밀번호: <code className="text-indigo-300">Demo1234!</code>
        </p>
      </div>
    </div>
  );
}
