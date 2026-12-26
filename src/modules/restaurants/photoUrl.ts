export const photoUrl = (id: string, revision?: string | null) =>
  revision ? `/api/media/menu/${id}/${revision}` : null;
