import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { ExplorePage } from './pages/ExplorePage';
import { LoginPage } from './pages/LoginPage';
import { MyBookingsPage } from './pages/MyBookingsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { PartnerDashboardPage } from './pages/PartnerDashboardPage';
import { PlannerAnalyticsPage } from './pages/PlannerAnalyticsPage';
import { TourPlannerPage } from './pages/TourPlannerPage';
import { VenueDetailPage } from './pages/VenueDetailPage';

function RequireAuthRoute({
  children,
  roles,
}: {
  children: React.ReactElement;
  roles?: Array<'PLANNER' | 'PARTNER' | 'ADMIN'>;
}) {
  const { user, loading } = useAuth();
  if (loading) {
    return <div className="h-48 rounded-2xl bg-slate-200 animate-pulse" />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (roles && !roles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }
  return children;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppShell>
          <Routes>
            <Route path="/" element={<ExplorePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/venues/:id" element={<VenueDetailPage />} />
            <Route
              path="/tour-planner"
              element={
                <RequireAuthRoute roles={['PLANNER', 'ADMIN']}>
                  <TourPlannerPage />
                </RequireAuthRoute>
              }
            />
            <Route
              path="/bookings"
              element={
                <RequireAuthRoute roles={['PLANNER', 'PARTNER', 'ADMIN']}>
                  <MyBookingsPage />
                </RequireAuthRoute>
              }
            />
            <Route
              path="/planner/analytics"
              element={
                <RequireAuthRoute roles={['PLANNER', 'ADMIN']}>
                  <PlannerAnalyticsPage />
                </RequireAuthRoute>
              }
            />
            <Route
              path="/partner"
              element={
                <RequireAuthRoute roles={['PARTNER', 'ADMIN']}>
                  <PartnerDashboardPage />
                </RequireAuthRoute>
              }
            />
            <Route
              path="/admin"
              element={
                <RequireAuthRoute roles={['ADMIN']}>
                  <AdminDashboardPage />
                </RequireAuthRoute>
              }
            />
            <Route
              path="/notifications"
              element={
                <RequireAuthRoute>
                  <NotificationsPage />
                </RequireAuthRoute>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AppShell>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
