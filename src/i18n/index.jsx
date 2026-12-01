import React, { createContext, useContext } from 'react';
import { makeLangValue } from './core.js';

const LangContext = createContext(makeLangValue('en'));

export function LangProvider({ value, children }) {
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang() {
  return useContext(LangContext);
}
