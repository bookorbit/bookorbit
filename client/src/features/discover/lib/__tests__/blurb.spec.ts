import { describe, expect, it } from 'vitest'
import { splitBlurb } from '../blurb'

describe('splitBlurb', () => {
  it('lifts the publisher’s all-caps opening out of the blurb', () => {
    expect(splitBlurb('#1 NEW YORK TIMES AND USA TODAY BESTSELLER This emotionally devastating novel')).toEqual({
      tagline: '#1 NEW YORK TIMES AND USA TODAY BESTSELLER',
      body: 'This emotionally devastating novel',
    })
    expect(splitBlurb('A NEW YORK TIMES BESTSELLER A GOOD MORNING AMERICA BOOK CLUB PICK From the author').tagline).toBe(
      'A NEW YORK TIMES BESTSELLER A GOOD MORNING AMERICA BOOK CLUB PICK',
    )
  })

  it('leaves a blurb alone when it opens with a short acronym, has no capitals or is all capitals', () => {
    expect(splitBlurb('NPR calls it a triumph.')).toEqual({ tagline: null, body: 'NPR calls it a triumph.' })
    expect(splitBlurb('The acclaimed, prize-winning writer returns')).toEqual({ tagline: null, body: 'The acclaimed, prize-winning writer returns' })
    expect(splitBlurb('AN ENTIRELY SHOUTED BLURB')).toEqual({ tagline: null, body: 'AN ENTIRELY SHOUTED BLURB' })
  })

  it('gives the sentence back its opening word', () => {
    expect(splitBlurb('NEW YORK TIMES BESTSELLER A sweeping historical adventure')).toEqual({
      tagline: 'NEW YORK TIMES BESTSELLER',
      body: 'A sweeping historical adventure',
    })
    expect(splitBlurb('THE SUNDAY TIMES BESTSELLER I never meant to stay')).toEqual({
      tagline: 'THE SUNDAY TIMES BESTSELLER',
      body: 'I never meant to stay',
    })
    expect(splitBlurb('BESTSELLER IN ITALIA È una storia').body).toBe('È una storia')
    expect(splitBlurb('NPR PICK A story').tagline).toBeNull()
    expect(splitBlurb('NAMED A BEST BOOK OF THE YEAR "A masterly adventure."')).toEqual({
      tagline: 'NAMED A BEST BOOK OF THE YEAR',
      body: '"A masterly adventure."',
    })
  })

  it('reads capitals in other scripts', () => {
    expect(splitBlurb('BESTSELLER DER SPIEGEL ÜBERALL Ein bewegender Roman').tagline).toBe('BESTSELLER DER SPIEGEL ÜBERALL')
  })
})
