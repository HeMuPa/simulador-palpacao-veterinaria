import { Color3 } from '@babylonjs/core';

export type ViewMode = 'opaco' | 'translucido' | 'oculto';

/** Grupo de visualização (um controle no painel) e os meshes do GLB que ele inclui. */
export interface OrganGroup {
  id: string;
  label: string;
  meshes: string[];
  color: Color3;
  mode: ViewMode;
  /** Opacidade no modo translúcido. */
  alpha: number;
}

export const ORGAN_GROUPS: OrganGroup[] = [
  { id: 'cat', label: 'Gato', meshes: ['cat_body', 'cat_eyes'], color: Color3.FromHexString('#b5653a'), mode: 'opaco', alpha: 0.3 },
  { id: 'kidneys', label: 'Rins', meshes: ['kidney_right', 'kidney_left'], color: Color3.FromHexString('#9b3b34'), mode: 'opaco', alpha: 0.45 },
  { id: 'bladder', label: 'Bexiga', meshes: ['bladder'], color: Color3.FromHexString('#d9bf5f'), mode: 'opaco', alpha: 0.45 },
  // a pele é a superfície da física (o dedo aperta nela); o gato a encapa, então fica invisível
  { id: 'skin', label: 'Pele', meshes: ['skin'], color: Color3.FromHexString('#d8b49c'), mode: 'oculto', alpha: 0.1 },
  { id: 'liver', label: 'Fígado', meshes: ['liver'], color: Color3.FromHexString('#6b2424'), mode: 'translucido', alpha: 0.25 },
  { id: 'stomach', label: 'Estômago', meshes: ['stomach'], color: Color3.FromHexString('#c98d7c'), mode: 'translucido', alpha: 0.25 },
  { id: 'intestines', label: 'Intestinos', meshes: ['intestines'], color: Color3.FromHexString('#c7a17c'), mode: 'translucido', alpha: 0.22 },
  { id: 'pancreas', label: 'Pâncreas', meshes: ['pancreas'], color: Color3.FromHexString('#dba897'), mode: 'oculto', alpha: 0.3 },
  { id: 'vessels', label: 'Vasos', meshes: ['vessels'], color: Color3.FromHexString('#b0232a'), mode: 'translucido', alpha: 0.35 },
];

export const DEFORMABLE_LABELS: Record<string, string> = {
  kidney_right: 'Rim direito',
  kidney_left: 'Rim esquerdo',
  bladder: 'Bexiga',
  skin: 'Pele',
};
