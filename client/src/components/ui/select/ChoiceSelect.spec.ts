import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { SelectRoot } from 'reka-ui'

import ChoiceSelect from './ChoiceSelect.vue'

const options = [
  { value: null, label: '选择书库' },
  { value: 7, label: '电子书' },
  { value: '7', label: '编号为字符串的选项' },
  { value: 9, label: '只读书库', disabled: true },
]

describe('ChoiceSelect', () => {
  it('preserves the value type and keeps the accessible name when the selection changes', async () => {
    const wrapper = mount(ChoiceSelect, { props: { options, modelValue: null, label: '目标书库' } })
    const trigger = wrapper.get('[role="combobox"]')
    expect(trigger.attributes('aria-label')).toBe('目标书库')
    expect(trigger.text()).toContain('选择书库')
    const root = wrapper.getComponent(SelectRoot)
    for (const value of [7, '7', null, 9, 'unknown']) root.vm.$emit('update:modelValue', JSON.stringify(value))
    expect(wrapper.emitted('update:modelValue')).toEqual([[7], ['7'], [null]])
    await wrapper.setProps({ modelValue: 7 })
    expect(trigger.text()).toContain('电子书')
    wrapper.unmount()
  })

  it('blocks changes while busy or without options', async () => {
    const wrapper = mount(ChoiceSelect, { props: { options, modelValue: 7, label: '目标书库', disabled: true } })
    expect(wrapper.get('button').attributes()).toHaveProperty('disabled')
    wrapper.getComponent(SelectRoot).vm.$emit('update:modelValue', 'null')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.setProps({ disabled: false, options: [] })
    expect(wrapper.get('button').attributes()).toHaveProperty('disabled')
    wrapper.unmount()
  })
})
