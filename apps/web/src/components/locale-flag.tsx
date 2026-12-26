import {
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem
} from '@/components/ui/select'
import { LOCALES, type Locale } from '@b2b-saas-starter/i18n/locale'

function LocaleFlag({ locale }: { readonly locale: Locale }) {
  return (
    <img
      aria-hidden="true"
      alt=""
      className="h-4 w-6 shrink-0 rounded-sm object-cover"
      draggable="false"
      src={`/flags/${locale === 'nb' ? 'no' : 'us'}.svg`}
    />
  )
}

const languageNames = { en: 'English', nb: 'Norsk' } satisfies Record<Locale, string>

function Language({ locale }: { readonly locale: Locale }) {
  return (
    <>
      <LocaleFlag locale={locale} />
      {languageNames[locale]}
    </>
  )
}

export function LocaleValue({ locale }: { readonly locale: Locale }) {
  return (
    <SelectValue>
      <Language locale={locale} />
    </SelectValue>
  )
}

export function LocaleOptions() {
  return (
    <SelectContent>
      <SelectGroup>
        {LOCALES.map((locale) => (
          <SelectItem key={locale} value={locale}>
            <Language locale={locale} />
          </SelectItem>
        ))}
      </SelectGroup>
    </SelectContent>
  )
}
