import { createFileRoute, Navigate } from '@tanstack/react-router';

import { StudioApp } from '#components/studio-app';

// One match keeps the editor, canvas, and undo stack mounted across all three views.
export const Route = createFileRoute('/{-$view}/{-$id}')({
  loader: async () => {
    if (!import.meta.env.SSR) {
      await import('../components/studio.css');
    }
  },
  component: Workspace,
});

function Workspace() {
  const { view, id } = Route.useParams();
  if (view !== undefined && view !== 'design' && view !== 'build' && view !== 'recipe') {
    return <Navigate to="/{-$view}/{-$id}" params={{ view: undefined, id: undefined }} replace />;
  }
  return <StudioApp view={view} id={id} />;
}
