import { Pipe, PipeTransform } from '@angular/core';

@Pipe({
    name: 'highlightedText',
    standalone: false
})
export class HighlightedTextPipe implements PipeTransform {

  transform(value: string, args: any): string {
    if(!args || !value) return value;
    // il testo cercato è input dell'utente: va trattato come testo, non come espressione regolare
    const escaped = String(args).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp("\\b("+escaped+"\\b)", 'igm');
    value = value.replace(re, '<span class="badge bg-warning rounded-pill text-white">$1</span>');
    return value;
  }

}
