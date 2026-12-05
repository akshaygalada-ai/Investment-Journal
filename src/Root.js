import { useState } from 'react';
import App from './App';
import Momentum from './Momentum';
import './Momentum.css';

export default function Root() {
  const [tab, setTab] = useState('journal');
  return (
    <>
      <div className="tabbar">
        <div className="tabbar-inner">
          <button className={tab === 'journal' ? 'tab active' : 'tab'} onClick={() => setTab('journal')}>Journal</button>
          <button className={tab === 'momentum' ? 'tab active' : 'tab'} onClick={() => setTab('momentum')}>Momentum</button>
        </div>
      </div>
      {tab === 'journal' ? <App /> : <Momentum />}
    </>
  );
}
