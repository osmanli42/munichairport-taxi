import { useEffect, useState } from 'react';

/** Telefon (dikey ya da yatay tutulmuş): kayıt çerçevesiz ve ekran genişliğinde gösterilir */
export function useSmallScreen() {
  const [small, setSmall] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px), (max-height: 500px) and (pointer: coarse)');
    const f = () => setSmall(mq.matches);
    f(); mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return small;
}
