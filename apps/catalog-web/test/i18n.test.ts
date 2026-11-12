import {it,expect,vi} from 'vitest';
vi.mock('../src/workspace-preferences.js',()=>({getPreferences:()=>({language:'pt'})}));
import {t} from '../src/i18n.js';
it('interpolates shared explorer named values and existing positional values',()=>{
 expect(t('{count} photos',{count:2})).toBe('2 fotografias');
 expect(t('Value {0}',7)).toBe('Value 7');
 expect(t('Unknown {missing}',{count:2})).toBe('Unknown {missing}');
 expect(t('Climbing Gym')).toBe('Rocódromo');
 expect(t('Training boards')).toBe('Pranchas de treino');
});
