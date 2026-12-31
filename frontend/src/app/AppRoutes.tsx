import { lazy, Suspense } from 'react';
import { LoadingState } from '../components/StateViews';
import { editorial } from '../strings/editorial';
import { CollectionPage, CollectionsPage } from '../features/editorial/Collections';
import { FranchisePage } from '../features/movies/FranchisePage';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from '../components/AppLayout';
import { AdminRoute, GuestRoute, ProtectedRoute } from '../features/auth/RouteGuards';
import { LoginPage } from '../features/auth/pages/LoginPage';
import { RegisterPage } from '../features/auth/pages/RegisterPage';
import { MovieDetailPage } from '../features/movies/pages/MovieDetailPage';
import { MovieListPage } from '../features/movies/pages/MovieListPage';
import { LegacyTitleRedirect, LegacyWatchRedirect } from '../features/movies/LegacyTitleRoutes';
import { AdminMovieListPage } from '../features/movies/pages/AdminMovieListPage';
import { AdminMovieFormPage } from '../features/movies/pages/AdminMovieFormPage';
import { AdminEpisodesPage, AdminFranchisePage, AdminFranchisesPage } from '../features/movies/pages/AdminContentPages';
import { AdminMovieUploadPage } from '../features/movies/pages/AdminMovieUploadPage';
import { WatchPage } from '../features/player/pages/WatchPage';
import { ContinueWatchingPage } from '../features/progress/pages/ContinueWatchingPage';
import { LibraryPage } from '../features/library/LibraryPage';
import { SearchPage } from '../features/search/SearchPage';
import { AccountPage } from '../features/auth/AccountPage';
import { ForbiddenPage } from '../pages/AccessPages';
import { ViewerHome } from '../pages/ViewerHome';
import { HomePage } from '../pages/HomePage';
import { NotFoundPage } from '../pages/NotFoundPage';

const AdminBatchPage = lazy(() => import('../features/movies/pages/AdminBatchPage'));
const AdminQueuePage = lazy(() => import('../features/movies/pages/AdminQueuePage'));
const AdminEditorialPage = lazy(() => import('../features/admin/AdminEditorialPage')
  .then(module => ({ default: module.AdminEditorialPage })));

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route element={<GuestRoute signedInPath="/home" />}>
          <Route index element={<HomePage />} />
        </Route>
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="forbidden" element={<ForbiddenPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="home" element={<ViewerHome />} />
          <Route path="collections" element={<CollectionsPage />} />
          <Route path="collections/:id" element={<CollectionPage />} />
          <Route path="titles" element={<MovieListPage />} />
          <Route path="library" element={<LibraryPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="franchises/:franchiseId" element={<FranchisePage />} />
          <Route path="titles/:movieId" element={<MovieDetailPage />} />
          <Route path="watch/:episodeId" element={<WatchPage />} />
          <Route path="movies" element={<LegacyTitleRedirect />} />
          <Route path="movies/:movieId" element={<LegacyTitleRedirect />} />
          <Route path="movies/:movieId/watch" element={<LegacyWatchRedirect />} />
          <Route path="continue-watching" element={<ContinueWatchingPage />} />
          <Route path="account" element={<AccountPage />} />
        </Route>
        <Route element={<AdminRoute />}>
          <Route path="admin/collections/:editor?" element={
            <Suspense fallback={<LoadingState label={editorial.loading} />}><AdminEditorialPage /></Suspense>
          } />
          <Route path="admin" element={<Navigate replace to="/admin/titles" />} />
          <Route path="admin/titles/:movieId/batch" element={
            <Suspense fallback={<LoadingState label={editorial.loading} />}><AdminBatchPage /></Suspense>
          } />
          <Route path="admin/queue" element={
            <Suspense fallback={<LoadingState label={editorial.loading} />}><AdminQueuePage /></Suspense>
          } />
          <Route path="admin/titles" element={<AdminMovieListPage />} />
          <Route path="admin/titles/new" element={<AdminMovieFormPage />} />
          <Route path="admin/titles/:movieId/edit" element={<AdminMovieFormPage />} />
          <Route path="admin/titles/:movieId/video" element={<AdminMovieUploadPage />} />
          <Route path="admin/franchises" element={<AdminFranchisesPage />} />
          <Route path="admin/franchises/:franchiseId" element={<AdminFranchisePage />} />
          <Route path="admin/titles/:movieId/episodes" element={<AdminEpisodesPage />} />
          <Route path="admin/titles/:movieId/episodes/:episodeId/video" element={<AdminMovieUploadPage />} />
          <Route path="admin/movies/*" element={<LegacyTitleRedirect />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
