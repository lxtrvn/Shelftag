import React, { useState } from 'react';

// Sample Counter & Interactive Canvas project
export default function App() {
 const [count, setCount] = useState(0);
 const [color, setColor] = useState('#38bdf8');

 return (
 <div className="min-h-screen bg-stone-900 text-stone-100 p-8 flex flex-col items-center justify-center font-sans">
 <div className="max-w-md w-full bg-stone-800/80 border border-stone-700 p-6 rounded-2xl shadow-xl space-y-6">
 <h1 className="text-2xl font-bold tracking-tight text-center">My Putty App</h1>
 <div className="text-center py-6 bg-stone-950/60 rounded-xl border border-stone-800">
 <span className="text-6xl font-black tabular-nums" style={{ color }}>{count}</span>
 </div>
 <div className="flex gap-3 justify-center">
 <button 
 onClick={() => setCount(c => c - 1)}
 className="px-5 py-2.5 rounded-lg bg-stone-700 hover:bg-stone-600 font-medium transition active:scale-95"
 >
 - 1
 </button>
 <button 
 onClick={() => setCount(c => c + 1)}
 className="px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 font-medium text-stone-950 transition active:scale-95"
 >
 + 1
 </button>
 <button 
 onClick={() => setCount(0)}
 className="px-4 py-2.5 rounded-lg border border-stone-700 text-stone-400 hover:text-stone-200"
 >
 Reset
 </button>
 </div>
 <div className="flex items-center justify-between pt-2 border-t border-stone-700/50 text-xs text-stone-400">
 <span>Accent Color</span>
 <div className="flex gap-1.5">
 {['#38bdf8', '#34d399', '#f43f5e', '#fbbf24', '#a855f7'].map(c => (
 <button 
 key={c} 
 onClick={() => setColor(c)}
 className="w-5 h-5 rounded-full border border-stone-600 transition hover:scale-110"
 style={{ backgroundColor: c }}
 />
 ))}
 </div>
 </div>
 </div>
 </div>
 );
}