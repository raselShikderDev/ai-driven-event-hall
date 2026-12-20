'use client';

import { useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '@/lib/store/hooks';
import { fetchSpaces } from './spaces.slice';

export function SpacesCatalog() {
  const dispatch = useAppDispatch();
  const { items, status, error } = useAppSelector((state) => state.spaces);

  useEffect(() => {
    if (status === 'idle') void dispatch(fetchSpaces());
  }, [dispatch, status]);

  return (
    <section aria-labelledby="spaces-title" aria-live="polite">
      <div className="catalog-heading">
        <div>
          <h2 id="spaces-title">Explore the spaces</h2>
          <p>Public venue information from the EventHall API.</p>
        </div>
        {status === 'succeeded' && <p>{items.length} {items.length === 1 ? 'space' : 'spaces'}</p>}
      </div>

      {status === 'loading' && (
        <div className="space-grid" aria-label="Loading spaces">
          <div className="skeleton" aria-hidden="true" />
          <div className="skeleton" aria-hidden="true" />
          <div className="skeleton" aria-hidden="true" />
        </div>
      )}

      {status === 'failed' && (
        <div className="state-card error-card" role="alert">
          <h3>Spaces didn’t load</h3>
          <p>{error}</p>
          <button className="btn" type="button" onClick={() => void dispatch(fetchSpaces())}>Try again</button>
        </div>
      )}

      {status === 'succeeded' && items.length === 0 && (
        <div className="state-card">
          <h3>No published spaces yet</h3>
          <p>Please check back later for venue information.</p>
        </div>
      )}

      {status === 'succeeded' && items.length > 0 && (
        <div className="space-grid">
          {items.map((space) => (
            <article className="space-card" key={space.id}>
              <span className="card-symbol" aria-hidden="true">✦</span>
              <h3>{space.name}</h3>
              <p className="capacity">
                Seated capacity: {space.capacitySeated.toLocaleString()}
                {space.capacityStanding > 0 ? ' · Standing capacity: ' + space.capacityStanding.toLocaleString() : ''}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
