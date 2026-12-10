import { useEffect, useState } from 'react';
import { useServices } from '../../app/services.tsx';
import type { Profile } from '../../data/types.ts';

/** The signed-in profile (null for guests); `loading` until the first answer arrives. */
export function useProfile(): { profile: Profile | null; loading: boolean } {
  const { data } = useServices();
  const [state, setState] = useState<{ profile: Profile | null; loading: boolean }>({ profile: null, loading: true });
  useEffect(() => {
    let alive = true;
    data.profiles
      .getCurrentProfile()
      .then((profile) => alive && setState({ profile, loading: false }))
      .catch(() => alive && setState({ profile: null, loading: false }));
    const off = data.profiles.onProfileChange((profile) => alive && setState({ profile, loading: false }));
    return () => {
      alive = false;
      off();
    };
  }, [data]);
  return state;
}
