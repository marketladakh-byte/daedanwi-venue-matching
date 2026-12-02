import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Building2,
  CalendarRange,
  Compass,
  FileCheck2,
  LogIn,
  LogOut,
  Menu,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const ROLE_BADGE: Record<string, { label: string; cls: string }> = {
  PLANNER: { label: '공연 기획자', cls: 'bg-indigo-100 text-indigo-800' },
  PARTNER: { label: '공연장 운영자', cls: 'bg-emerald-100 text-emerald-800' },
  ADMIN: { label: '시스템 관리자', cls: 'bg-amber-100 text-amber-800' },
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, unreadCount, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    setMenuOpen(false);
    navigate('/login');
  };

  const navLinkClass = (path: string) => {
    const active = location.pathname === path || (path !== '/' && location.pathname.startsWith(path));
    return `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
      active
        ? 'bg-indigo-600 text-white shadow-sm'
        : 'text-slate-200 hover:bg-slate-800 hover:text-white'
    }`;
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 max-w-full overflow-x-hidden">
      <header className="sticky top-0 z-50 bg-slate-900 text-white shadow-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex h-16 items-center justify-between gap-2">
            <Link
              to="/"
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 font-bold tracking-tight text-white shrink-0"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 text-sm font-extrabold">
                전
              </span>
              <span className="text-base sm:text-lg">대단위전국매칭</span>
            </Link>

            <nav
              aria-label="주요 메뉴"
              className={`${
                menuOpen
                  ? 'flex flex-col absolute left-0 right-0 top-16 bg-slate-900 border-t border-slate-800 px-4 py-3 gap-1.5 shadow-xl'
                  : 'hidden'
              } md:static md:flex md:flex-row md:items-center md:gap-1 md:bg-transparent md:border-0 md:p-0 md:shadow-none`}
            >
              <Link
                to="/"
                data-testid="nav-explore"
                onClick={() => setMenuOpen(false)}
                className={navLinkClass('/')}
              >
                <Compass className="h-4 w-4" />
                <span>공연장 탐색</span>
              </Link>

              {(user?.role === 'PLANNER' || user?.role === 'ADMIN') && (
                <>
                  <Link
                    to="/tour-planner"
                    data-testid="nav-tour-planner"
                    onClick={() => setMenuOpen(false)}
                    className={navLinkClass('/tour-planner')}
                  >
                    <CalendarRange className="h-4 w-4" />
                    <span>투어 플래너</span>
                  </Link>
                  <Link
                    to="/bookings"
                    data-testid="nav-bookings"
                    onClick={() => setMenuOpen(false)}
                    className={navLinkClass('/bookings')}
                  >
                    <FileCheck2 className="h-4 w-4" />
                    <span>대관 신청</span>
                  </Link>
                  <Link
                    to="/planner/analytics"
                    data-testid="nav-planner-analytics"
                    onClick={() => setMenuOpen(false)}
                    className={navLinkClass('/planner/analytics')}
                  >
                    <BarChart3 className="h-4 w-4" />
                    <span>정산·현황</span>
                  </Link>
                </>
              )}

              {(user?.role === 'PARTNER' || user?.role === 'ADMIN') && (
                <Link
                  to="/partner"
                  data-testid="nav-partner"
                  onClick={() => setMenuOpen(false)}
                  className={navLinkClass('/partner')}
                >
                  <Building2 className="h-4 w-4" />
                  <span>파트너 포털</span>
                </Link>
              )}

              {user?.role === 'ADMIN' && (
                <Link
                  to="/admin"
                  data-testid="nav-admin"
                  onClick={() => setMenuOpen(false)}
                  className={navLinkClass('/admin')}
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>관리자</span>
                </Link>
              )}

              {user && (
                <Link
                  to="/notifications"
                  data-testid="nav-notifications"
                  onClick={() => setMenuOpen(false)}
                  className={navLinkClass('/notifications')}
                >
                  <Bell className="h-4 w-4" />
                  <span>알림</span>
                  {unreadCount > 0 && (
                    <span className="ml-0.5 rounded-full bg-rose-500 px-1.5 py-0.5 text-[11px] font-bold text-white">
                      {unreadCount}
                    </span>
                  )}
                </Link>
              )}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              {user ? (
                <>
                  <span
                    className={`hidden sm:inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
                      ROLE_BADGE[user.role]?.cls ?? 'bg-slate-200 text-slate-800'
                    }`}
                  >
                    {ROLE_BADGE[user.role]?.label ?? user.role}
                  </span>
                  <span className="hidden lg:inline-block text-xs text-slate-300 truncate max-w-[90px]">
                    {user.name}
                  </span>
                  <button
                    type="button"
                    data-testid="nav-logout"
                    onClick={() => void handleLogout()}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>로그아웃</span>
                  </button>
                </>
              ) : location.pathname !== '/login' ? (
                <Link
                  to="/login"
                  data-testid="nav-login"
                  onClick={() => setMenuOpen(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs sm:text-sm font-semibold text-white hover:bg-indigo-400"
                >
                  <LogIn className="h-4 w-4" />
                  <span>로그인</span>
                </Link>
              ) : null}

              <button
                type="button"
                aria-label="메뉴"
                onClick={() => setMenuOpen((prev) => !prev)}
                className="p-2 rounded-lg text-slate-200 hover:bg-slate-800 md:hidden"
              >
                {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">{children}</main>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
        대단위전국매칭 — 전국 5대 권역 공연장 실시간 검색 · 투어 플래너 · 대관 통합 관리 플랫폼
      </footer>
    </div>
  );
}
