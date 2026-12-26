import { Luggage } from 'lucide-react';

/** Ein Symbol je Koffer, der hineinpasst. Die Zahl steht als Text daneben, daher nur Bild. */
export default function Bags({ n }: { n: number }) {
  return (
    <span className="mt-1.5 flex flex-wrap gap-1" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <Luggage key={i} size={17} strokeWidth={1.75} style={{ color: '#0f1b2d' }} />
      ))}
    </span>
  );
}
